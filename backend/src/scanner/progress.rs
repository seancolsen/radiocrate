//! How far along a scan is, for the onboarding page's progress (`collection.scan_progress`).
//!
//! The scan reports into a [`ScanProgress`] as it goes: which [`ScanPhase`] it's in, and how
//! much of that phase is done, counted from the rayon threads that do the work. Anything may
//! read it at any time, without the database's lock, which the scan holds throughout. The
//! counters are atomics; the rest is behind a mutex taken only for a moment.

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use api_schema::{ScanPhase, ScanState};

/// What a scan found, once it's done.
#[derive(Debug, Clone, Copy, Default)]
pub struct ScanSummary {
    pub files: u64,
    pub new_tracks: u64,
    pub new_albums: u64,
}

struct Status {
    state: ScanState,
    phase: Option<ScanPhase>,
    covers: bool,
    started: Option<Instant>,
    phase_started: Option<Instant>,
    /// How long the scan took, once it's over.
    took: Option<Duration>,
    files: Option<u64>,
    summary: Option<ScanSummary>,
    error: Option<String>,
}

/// The latest scan's progress. See the module docs.
pub struct ScanProgress {
    status: Mutex<Status>,
    done: AtomicU64,
    /// The phase's total, or [`UNKNOWN`].
    total: AtomicU64,
}

const UNKNOWN: u64 = u64::MAX;

impl Default for ScanProgress {
    fn default() -> Self {
        ScanProgress {
            status: Mutex::new(Status {
                state: ScanState::Idle,
                phase: None,
                covers: true,
                started: None,
                phase_started: None,
                took: None,
                files: None,
                summary: None,
                error: None,
            }),
            done: AtomicU64::new(0),
            total: AtomicU64::new(UNKNOWN),
        }
    }
}

impl ScanProgress {
    /// A scan has been asked for, and will start once it has the database's lock: it's running
    /// from here on, in no phase yet.
    pub(crate) fn queue(&self) {
        let mut status = self.status.lock().unwrap();
        let covers = status.covers;
        *status = Status {
            state: ScanState::Running,
            phase: None,
            covers,
            started: Some(Instant::now()),
            phase_started: None,
            took: None,
            files: None,
            summary: None,
            error: None,
        };
        self.done.store(0, Ordering::Relaxed);
        self.total.store(UNKNOWN, Ordering::Relaxed);
    }

    /// A scan is starting, which will (`covers`) or won't look for new albums' covers.
    pub(crate) fn start(&self, covers: bool) {
        let now = Instant::now();
        let mut status = self.status.lock().unwrap();
        *status = Status {
            state: ScanState::Running,
            phase: None,
            covers,
            started: Some(now),
            phase_started: Some(now),
            took: None,
            files: None,
            summary: None,
            error: None,
        };
        drop(status);
        self.phase(ScanPhase::Finding, None);
    }

    /// The scan has moved on to `phase`, which has `total` to do, if that's known.
    pub(crate) fn phase(&self, phase: ScanPhase, total: Option<u64>) {
        let mut status = self.status.lock().unwrap();
        status.phase = Some(phase);
        status.phase_started = Some(Instant::now());
        self.done.store(0, Ordering::Relaxed);
        self.total
            .store(total.unwrap_or(UNKNOWN), Ordering::Relaxed);
    }

    /// One more of the phase's units is done.
    pub(crate) fn advance(&self) {
        self.done.fetch_add(1, Ordering::Relaxed);
    }

    /// The scan found `files` audio files in all.
    pub(crate) fn found(&self, files: u64) {
        self.status.lock().unwrap().files = Some(files);
    }

    /// The scan is over: it found `summary`, or failed with an error.
    pub(crate) fn finish(&self, outcome: Result<ScanSummary, String>) {
        let mut status = self.status.lock().unwrap();
        status.took = status.started.map(|started| started.elapsed());
        match outcome {
            Ok(summary) => {
                status.state = ScanState::Done;
                status.summary = Some(summary);
            }
            Err(error) => {
                status.state = ScanState::Failed;
                status.error = Some(error);
            }
        }
    }

    /// Whether a scan is running.
    pub fn running(&self) -> bool {
        self.status.lock().unwrap().state == ScanState::Running
    }

    /// Where the scan stands, for the client.
    pub fn snapshot(&self) -> api_schema::ScanProgress {
        let status = self.status.lock().unwrap();
        let millis = |d: Duration| u64::try_from(d.as_millis()).unwrap_or(u64::MAX);
        let elapsed = status
            .took
            .or_else(|| status.started.map(|started| started.elapsed()))
            .unwrap_or_default();
        let phase_elapsed = if status.took.is_some() {
            Duration::ZERO
        } else {
            status
                .phase_started
                .map(|started| started.elapsed())
                .unwrap_or_default()
        };
        let total = self.total.load(Ordering::Relaxed);
        api_schema::ScanProgress {
            state: status.state,
            phase: status.phase,
            done: self.done.load(Ordering::Relaxed),
            total: (total != UNKNOWN).then_some(total),
            covers: status.covers,
            elapsed_ms: millis(elapsed),
            phase_elapsed_ms: millis(phase_elapsed),
            files: status.files,
            new_tracks: status.summary.map(|s| s.new_tracks),
            new_albums: status.summary.map(|s| s.new_albums),
            error: status.error.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_scan_reports_its_phases_counts_and_outcome() {
        let progress = ScanProgress::default();
        assert_eq!(progress.snapshot().state, ScanState::Idle);

        progress.start(false);
        progress.advance();
        progress.advance();
        let finding = progress.snapshot();
        assert_eq!(finding.state, ScanState::Running);
        assert_eq!(finding.phase, Some(ScanPhase::Finding));
        assert_eq!((finding.done, finding.total), (2, None));
        assert!(!finding.covers);

        progress.found(2);
        progress.phase(ScanPhase::Reading, Some(2));
        progress.advance();
        let reading = progress.snapshot();
        assert_eq!((reading.done, reading.total), (1, Some(2)));
        assert_eq!(reading.files, Some(2));

        progress.finish(Ok(ScanSummary {
            files: 2,
            new_tracks: 2,
            new_albums: 1,
        }));
        let done = progress.snapshot();
        assert_eq!(done.state, ScanState::Done);
        assert_eq!((done.new_tracks, done.new_albums), (Some(2), Some(1)));
        assert!(!progress.running());

        progress.start(true);
        progress.finish(Err("disk on fire".into()));
        let failed = progress.snapshot();
        assert_eq!(failed.state, ScanState::Failed);
        assert_eq!(failed.error.as_deref(), Some("disk on fire"));
        assert_eq!(failed.new_tracks, None);
    }
}
