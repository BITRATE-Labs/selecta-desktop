use super::*;
use matching::hint;

#[derive(Default, Clone, Debug, PartialEq)]
pub(super) struct Focus {
    ids: HashMap<String, usize>,
    titles: Vec<(String, usize)>,
}

impl Focus {
    pub(super) fn update(&mut self, request: &Value) {
        let mut next = Self::default();
        if let Some(rows) = request["rows"].as_array() {
            for (rank, row) in rows.iter().take(64).enumerate() {
                if let Some(id) = row["id"].as_str().and_then(number_id) {
                    next.ids.entry(id.to_string()).or_insert(rank);
                }
                if let Some(text) = row["title"].as_str() {
                    let name = hint(&text.chars().take(160).collect::<String>());
                    let name = name.strip_suffix("originalmix").unwrap_or(&name);
                    if name.chars().count() >= 3 {
                        next.titles.push((name.into(), rank));
                    }
                }
            }
        }
        *self = next;
    }
    fn rank(&self, number: Option<&str>, title: &str) -> usize {
        if let Some(rank) = number.and_then(|n| self.ids.get(n)) {
            return *rank;
        }
        self.titles
            .iter()
            .find_map(|(t, i)| title.contains(t).then_some(*i))
            .unwrap_or(usize::MAX)
    }
    pub(super) fn provider(&self, id: &str) -> usize {
        self.ids.get(id).copied().unwrap_or(usize::MAX)
    }
}
pub(super) struct Job {
    pub path: PathBuf,
    pub stamp: String,
    title: String,
    number: Option<String>,
}
impl Job {
    pub fn new(path: PathBuf, stamp: String) -> Self {
        let number = beatport::links::filename(&path).map(str::to_owned);
        let title = hint(&path.file_stem().unwrap_or_default().to_string_lossy());
        Self {
            path,
            stamp,
            title,
            number,
        }
    }
    pub fn tags(&mut self, entry: &Entry) {
        self.number = beatport::file_id(entry);
        self.title = hint(&entry.title);
    }
    pub(super) fn rank(&self, focus: &Focus) -> usize {
        focus.rank(self.number.as_deref(), &self.title)
    }
}

// Cheap header reads run ahead of whole-file hashing. The selected track
// can move ahead even when its title exists only in an embedded tag.
pub(super) struct Queue {
    focus: Focus,
    paths: Vec<Job>,
    tagged: VecDeque<Job>,
}
impl Queue {
    pub fn new(mut jobs: Vec<Job>) -> Self {
        jobs.reverse();
        Self {
            focus: Focus::default(),
            paths: jobs,
            tagged: VecDeque::new(),
        }
    }
    pub fn focus(&mut self, next: &Focus) {
        if self.focus == *next {
            return;
        }
        self.focus = next.clone();
        self.paths
            .sort_by_cached_key(|job| std::cmp::Reverse(job.rank(next)));
        self.tagged
            .make_contiguous()
            .sort_by_cached_key(|job| job.rank(next));
    }
    pub fn peek(&mut self) -> Option<Job> {
        if self
            .tagged
            .front()
            .is_some_and(|j| j.rank(&self.focus) == 0)
        {
            return None;
        }
        self.paths.pop()
    }
    pub fn push(&mut self, job: Job) {
        let rank = job.rank(&self.focus);
        if rank == usize::MAX {
            self.tagged.push_back(job);
            return;
        }
        let index = self.tagged.partition_point(|j| j.rank(&self.focus) <= rank);
        self.tagged.insert(index, job);
    }
    pub fn next(&mut self) -> Option<(Job, bool)> {
        let job = self.tagged.pop_front()?;
        let urgent = job.rank(&self.focus) != usize::MAX;
        Some((job, urgent))
    }
    pub fn empty(&self) -> bool {
        self.tagged.is_empty() && self.paths.is_empty()
    }
}
