use std::collections::HashMap;

pub const DEFAULT_TIMEOUT: u64 = 5000;

#[derive(Debug, Clone)]
pub struct Rule {
    pub name: String,
    pub severity: u8,
}

pub enum Severity {
    Error,
    Warn,
}

pub trait Label {
    fn label(&self) -> String;
}

impl Label for Rule {
    fn label(&self) -> String {
        format!("{}:{}", self.name, self.severity)
    }
}

pub struct RuleSet {
    rules: HashMap<String, Rule>,
}

impl RuleSet {
    pub fn new() -> Self {
        Self { rules: HashMap::new() }
    }

    pub fn add(&mut self, rule: Rule) {
        self.rules.insert(rule.name.clone(), rule);
    }
}

pub fn load_rules(path: &str) -> Vec<Rule> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| Rule { name: line.to_string(), severity: 0 })
        .collect()
}
