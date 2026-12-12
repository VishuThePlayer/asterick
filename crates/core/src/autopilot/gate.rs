//! Which gate the posts channel is under. Until the reviewer is measured and trusted
//! (`Store::reviewer_calibration`, `docs/design/learner-v3.md` section 5), it decides nothing: the
//! interim gate is pass/fail checks and the second reader only, at a lower pace.

use serde::Serialize;

use super::PostSettings;
use crate::store::{Calibration, Store, StoreError};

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
                detail: format!("{} At most {} a day.", calibration.detail, settings.per_day),
            };
        }
        Self {
            mode: Mode::Interim,
            detail: format!(
                "{} Pass/fail checks and the second reader decide; at most {} a day.",
                calibration.detail, settings.interim_per_day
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
    Ok(Gate::of(&store.reviewer_calibration().await?, settings))
}
