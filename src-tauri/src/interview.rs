//! The full-screen interview: which `ask_sequence` run, if any, is on it.
//!
//! An agent can only *suggest* the full screen (`surface: "full_screen"`). The
//! small panel shows that as an offer, and the window opens on the user's
//! click (`interview_open`). While it is open it owns its run: those questions
//! go to the window, everyone else's prompts wait quietly and are shown in the
//! panel once it closes.
//!
//! The window can close at any time (Escape, last answer, a crash). A question
//! still open at that moment simply returns to the panel.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use parking_lot::Mutex;

use crate::protocol::SeqMeta;

/// Window label; the frontend routes on it (src/main.tsx).
pub const LABEL: &str = "interview";

/// Where an arriving prompt belongs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// Next question of the run on the full-screen board.
    Interview,
    /// Someone else's prompt while the board is open: stay pending.
    Wait,
    Panel,
}

#[derive(Default)]
struct Inner {
    active: Option<String>,
    /// The window has reported something on screen.
    ready: bool,
    /// Runs already taken full screen; coming back must not offer it again.
    opened: HashSet<String>,
    /// Sequence metadata of pending prompts. Kept so a replayed prompt still
    /// knows its run.
    seq: HashMap<String, SeqMeta>,
}

#[derive(Clone, Default)]
pub struct Interviews(Arc<Mutex<Inner>>);

impl Interviews {
    /// Remember a new prompt's place in its run and forget settled prompts.
    pub fn note(&self, id: &str, seq: Option<&SeqMeta>, pending: &[String]) {
        let mut s = self.0.lock();
        s.seq.retain(|k, _| pending.contains(k));
        if let Some(seq) = seq {
            s.seq.insert(id.to_string(), seq.clone());
        }
    }

    pub fn seq(&self, id: &str) -> Option<SeqMeta> {
        let s = self.0.lock();
        let mut seq = s.seq.get(id)?.clone();
        seq.full_screen &= !s.opened.contains(&seq.run);
        Some(seq)
    }

    pub fn route(&self, id: &str) -> Route {
        let s = self.0.lock();
        match &s.active {
            None => Route::Panel,
            Some(run) if s.seq.get(id).is_some_and(|q| &q.run == run) => Route::Interview,
            Some(_) => Route::Wait,
        }
    }

    /// Put `id`'s run on the board. Fails when it isn't a sequence question or
    /// the board is taken.
    pub fn open(&self, id: &str) -> Result<(), String> {
        let mut s = self.0.lock();
        if s.active.is_some() {
            return Err("an interview is already open".into());
        }
        let run = s.seq.get(id).ok_or("this question is not part of a sequence")?.run.clone();
        s.opened.insert(run.clone());
        s.ready = false;
        s.active = Some(run);
        Ok(())
    }

    pub fn mark_ready(&self) {
        self.0.lock().ready = true;
    }

    /// Opened, but nothing has appeared yet.
    pub fn is_stuck(&self) -> bool {
        let s = self.0.lock();
        s.active.is_some() && !s.ready
    }

    /// Release the board. False when no interview was open.
    pub fn close(&self) -> bool {
        self.0.lock().active.take().is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seq(run: &str) -> SeqMeta {
        SeqMeta { index: 0, total: 3, last: false, run: run.into(), title: None, full_screen: true, busy: false }
    }

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn routes_only_its_own_run_to_the_board() {
        let i = Interviews::default();
        i.note("a", Some(&seq("r1")), &ids(&["a"]));
        i.note("b", Some(&seq("r2")), &ids(&["a", "b"]));
        i.note("c", None, &ids(&["a", "b", "c"]));
        assert_eq!(i.route("a"), Route::Panel);
        i.open("a").unwrap();
        assert_eq!(i.route("a"), Route::Interview);
        assert_eq!(i.route("b"), Route::Wait);
        assert_eq!(i.route("c"), Route::Wait);
        assert!(i.close());
        assert_eq!(i.route("a"), Route::Panel);
        assert!(!i.close());
    }

    #[test]
    fn only_one_board_and_only_for_sequences() {
        let i = Interviews::default();
        i.note("a", Some(&seq("r1")), &ids(&["a"]));
        i.note("c", None, &ids(&["a", "c"]));
        assert!(i.open("c").is_err());
        assert!(i.open("gone").is_err());
        i.open("a").unwrap();
        assert!(i.open("a").is_err());
    }

    #[test]
    fn full_screen_is_offered_once_per_run() {
        let i = Interviews::default();
        i.note("a", Some(&seq("r1")), &ids(&["a"]));
        assert!(i.seq("a").unwrap().full_screen);
        i.open("a").unwrap();
        i.close();
        assert!(!i.seq("a").unwrap().full_screen);
        // The user can still go back by hand.
        i.open("a").unwrap();
    }

    #[test]
    fn settled_prompts_are_forgotten() {
        let i = Interviews::default();
        i.note("a", Some(&seq("r1")), &ids(&["a"]));
        i.note("b", Some(&seq("r1")), &ids(&["b"]));
        assert!(i.seq("a").is_none());
        assert!(i.seq("b").is_some());
    }

    #[test]
    fn stuck_until_the_window_reports_in() {
        let i = Interviews::default();
        assert!(!i.is_stuck());
        i.note("a", Some(&seq("r1")), &ids(&["a"]));
        i.open("a").unwrap();
        assert!(i.is_stuck());
        i.mark_ready();
        assert!(!i.is_stuck());
    }
}
