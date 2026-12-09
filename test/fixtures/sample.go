package main

import (
	"fmt"
	"strings"
	"time"
)

const defaultTimeout = 5 * time.Second

type Rule struct {
	Name     string
	Severity int
}

func (r Rule) Label() string {
	return fmt.Sprintf("%s:%d", r.Name, r.Severity)
}

type RuleSet struct {
	rules map[string]Rule
}

func NewRuleSet() *RuleSet {
	return &RuleSet{rules: make(map[string]Rule)}
}

func (s *RuleSet) Add(rule Rule) {
	s.rules[rule.Name] = rule
}

func loadRules(path string) ([]Rule, error) {
	text, err := readFile(path)
	if err != nil {
		return nil, err
	}
	var rules []Rule
	for _, line := range strings.Split(text, "\n") {
		if strings.TrimSpace(line) != "" {
			rules = append(rules, Rule{Name: line})
		}
	}
	return rules, nil
}

func readFile(path string) (string, error) {
	return "", nil
}

func main() {
	rules, _ := loadRules("rules.txt")
	fmt.Println(len(rules), defaultTimeout)
}
