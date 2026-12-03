use crate::error::DomainError;
#[derive(Clone, Debug)]
enum Failure {
    Expected(DomainError),
    Unexpected(String),
}
impl Failure {
    fn from_error(e: anyhow::Error) -> Self {
        if let Some(d) = e.downcast_ref::<DomainError>() {
            Self::Expected(d.clone())
        } else if e
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            Self::Expected(DomainError::Missing(e.to_string()))
        } else {
            Self::Unexpected(format!("{e:#}"))
        }
    }
    fn error(self) -> anyhow::Error {
        match self {
            Self::Expected(d) => d.into(),
            Self::Unexpected(s) => anyhow::Error::msg(s),
        }
    }
}
use anyhow::Result;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
};
#[derive(Default)]
struct Flight {
    result: Mutex<Option<Result<PathBuf, Failure>>>,
    ready: Condvar,
}
#[derive(Default)]
pub(super) struct Flights(Mutex<HashMap<PathBuf, Arc<Flight>>>);
impl Flights {
    pub(super) fn run(
        &self,
        key: &Path,
        work: impl FnOnce() -> Result<PathBuf>,
    ) -> Result<PathBuf> {
        let (f, own) = {
            let mut jobs = self.0.lock().unwrap();
            if let Some(f) = jobs.get(key) {
                (f.clone(), false)
            } else {
                let f = Arc::new(Flight::default());
                jobs.insert(key.into(), f.clone());
                (f, true)
            }
        };
        if own {
            let r = work().map_err(Failure::from_error);
            *f.result.lock().unwrap() = Some(r.clone());
            self.0.lock().unwrap().remove(key);
            f.ready.notify_all();
            r.map_err(Failure::error)
        } else {
            let r = f
                .ready
                .wait_while(f.result.lock().unwrap(), |r| r.is_none())
                .unwrap();
            r.as_ref().unwrap().clone().map_err(Failure::error)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn concurrent_waiters_share_failure_classification_and_cause() {
        let jobs = Flights::default();
        let key = Path::new("tile");
        std::thread::scope(|scope| {
            let (begun, wait) = std::sync::mpsc::channel();
            let jobs = &jobs;
            let lead = scope.spawn(move || {
                jobs.run(key, || {
                    begun.send(()).unwrap();
                    while Arc::strong_count(jobs.0.lock().unwrap().get(key).unwrap()) < 3 {
                        std::thread::yield_now();
                    }
                    Err(DomainError::Invalid("bad pixels".into()).into())
                })
            });
            wait.recv().unwrap();
            let e = jobs.run(key, || panic!("second encoder")).unwrap_err();
            assert_eq!(
                lead.join()
                    .unwrap()
                    .unwrap_err()
                    .downcast_ref::<DomainError>(),
                e.downcast_ref::<DomainError>()
            );
            assert_eq!(e.to_string(), "bad pixels");
        });
    }
}
