"""Exercise the same pure normalization and rule evaluation the deployed resolver uses."""
import ast
import copy
from datetime import datetime, timezone
from pathlib import Path
import re
import unittest


def load_rules():
    path = Path(__file__).resolve().parents[1] / "genlayer" / "football_resolver.py"
    source = ast.parse(path.read_text())
    funcs = [node for node in source.body if isinstance(node, (ast.Assign, ast.FunctionDef))]
    scope = {"re": re, "datetime": datetime, "timezone": timezone}
    exec(compile(ast.Module(body=funcs, type_ignores=[]), str(path), "exec"), scope)
    return scope


RULES = load_rules()
KICKOFF = 1_796_500_800
FULL_TIME = {"name": "STATUS_FULL_TIME", "state": "post", "completed": True}
MATCH = {
    "date": "2026-12-05T20:00Z",
    "status": {"type": FULL_TIME},
    "competitors": [
        {"homeAway": "away", "team": {"id": "382"}, "score": "1"},
        {"homeAway": "home", "team": {"id": "337"}, "score": "2"},
    ],
}


class ResolverEvidenceTests(unittest.TestCase):
    def normalize(self, data):
        return RULES["normalize"](data, KICKOFF, 337, 382)

    def test_identity_and_score(self):
        self.assertEqual(self.normalize(MATCH), (KICKOFF, 1, 2, 1))
        fixture = copy.deepcopy(MATCH)
        fixture["competitors"][0]["team"]["id"] = "77"
        with self.assertRaises(ValueError):
            self.normalize(fixture)

    def test_in_play_and_shootout_remain_unresolved(self):
        fixture = copy.deepcopy(MATCH)
        fixture["status"]["type"] = {"name": "STATUS_IN_PROGRESS", "state": "in", "completed": False}
        self.assertEqual(self.normalize(fixture), (KICKOFF, 0, 0, 0))
        fixture["status"]["type"] = FULL_TIME
        fixture["competitors"][0]["shootoutScore"] = "5"
        self.assertEqual(self.normalize(fixture), (KICKOFF, 0, 0, 0))

    def test_bad_score_and_duplicate_competitor(self):
        fixture = copy.deepcopy(MATCH)
        fixture["competitors"][0]["score"] = "999"
        with self.assertRaises(ValueError):
            self.normalize(fixture)
        fixture["competitors"][0]["homeAway"] = "home"
        with self.assertRaises(ValueError):
            self.normalize(fixture)

    def test_postponement_and_rescheduling(self):
        fixture = copy.deepcopy(MATCH)
        fixture["status"]["type"]["name"] = "STATUS_POSTPONED"
        self.assertEqual(self.normalize(fixture), (KICKOFF, 2, 0, 0))
        fixture["date"] = "2026-12-05T21:00Z"
        self.assertEqual(self.normalize(fixture), (KICKOFF + 3600, 2, 0, 0))

    def test_selections_and_combinations(self):
        wins = RULES["outcomes"]
        self.assertTrue(wins([100, 203, 300], 2, 1))
        self.assertFalse(wins([100, 213, 300], 2, 1))
        self.assertTrue(wins([401], 0, 1))
        self.assertTrue(wins([501], 0, 1))
        self.assertFalse(wins([501], 1, 1))
        self.assertTrue(wins([611, 701], 0, 1))
        with self.assertRaises(ValueError):
            wins([100, 101], 2, 1)
        with self.assertRaises(ValueError):
            wins([402, 701], 0, 2)


if __name__ == "__main__":
    unittest.main()
