//! Job Manager. The job engine (`jobs/`) runs its own agent and loops, so in Rust the ability
//! only brings its skills folder, which the engine reads too.

use std::path::PathBuf;

use asterick_core::ability::{Ability, Manifest};

pub struct JobsAbility {
    skills_dir: PathBuf,
}

impl JobsAbility {
    pub fn new(skills_dir: PathBuf) -> Self {
        Self { skills_dir }
    }
}

impl Ability for JobsAbility {
    fn manifest(&self) -> Manifest {
        Manifest {
            id: "jobs",
            session_kind: None,
            skill_root: Some(self.skills_dir.clone()),
        }
    }
}
