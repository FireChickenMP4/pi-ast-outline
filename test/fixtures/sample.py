from dataclasses import dataclass
from typing import Iterable

TIMEOUT = 5000


@dataclass
class Rule:
    name: str
    severity: str = "error"

    def label(self) -> str:
        return f"{self.name}:{self.severity}"


class RuleSet:
    def __init__(self) -> None:
        self._rules: dict[str, Rule] = {}

    def add(self, rule: Rule) -> None:
        self._rules[rule.name] = rule

    def get(self, name: str) -> Rule | None:
        return self._rules.get(name)


def load_rules(path: str, *, timeout: int = TIMEOUT) -> Iterable[Rule]:
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                yield Rule(name=line.strip())


async def main() -> None:
    rules = RuleSet()
    for rule in load_rules("rules.txt"):
        rules.add(rule)
