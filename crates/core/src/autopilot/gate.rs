//! Which gate the posts channel is under. Until the reviewer is calibrated (learner-v3), its numbers
//! decide nothing: the interim gate is pass/fail checks and the second reader only, at a lower
//! pace (`docs/design/x-pages.md` section 6).

use serde::Serialize;

use super::PostSettings;
use crate::store::{Store, StoreError};

/// Whether the reviewer's numbers can be trusted to pick a post, and why, in plain words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Calibration {
    pub ready: bool,
    pub detail: String,
}

/// The reviewer's calibration. learner-v3 replaces this stub with its own
/// `Store::reviewer_calibration`; until then the interim gate is in force.
///
/// # Errors
/// The database failed.
#[allow(
    clippy::unused_async,
    reason = "the seam learner-v3 fills reads the database"
)]
pub async fn reviewer_calibration(_store: &Store) -> Result<Calibration, StoreError> {
    Ok(Calibration {
        ready: false,
        detail: "the reviewer is being rebuilt".to_owned(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Pass/fail checks and the second reader, `interim_per_day` a day.
    Interim,
    /// The reviewer picks among the drafts that pass, `per_day` a day.
    Full,
}

/// The gate in force, for the posts channel and the Automation page.
#[derive(Debug, Clone, Serialize)]
pub struct Gate {
    pub mode: Mode,
    pub detail: String,
}

impl Gate {
    #[must_use]
    pub fn of(calibration: &Calibration, settings: &PostSettings) -> Self {
        if calibration.ready {
            return Self {
                mode: Mode::Full,
                detail: format!(
                    "the reviewer picks, up to {} a day: {}",
                    settings.per_day, calibration.detail
                ),
            };
        }
        let pace = if settings.interim_per_day == 1 {
            "1 a day".to_owned()
        } else {
            format!("{} a day", settings.interim_per_day)
        };
        Self {
            mode: Mode::Interim,
            detail: format!(
                "interim gate: {pace}, pass/fail checks and a second reader only; the reviewer's \
                 numbers are not used while {}",
                calibration.detail
            ),
        }
    }

    /// How many automatic posts a day this gate allows.
    #[must_use]
    pub fn per_day(&self, settings: &PostSettings) -> u32 {
        match self.mode {
            Mode::Interim => settings.interim_per_day,
            Mode::Full => settings.per_day,
        }
    }
}

/// The gate in force now.
///
/// # Errors
/// The database failed.
pub async fn current(store: &Store, settings: &PostSettings) -> Result<Gate, StoreError> {
    Ok(Gate::of(&reviewer_calibration(store).await?, settings))
}
