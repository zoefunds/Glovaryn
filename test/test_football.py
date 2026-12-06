"""Exercise the same pure normalization and rule evaluation the deployed resolver uses."""
import ast
import copy
import json
from datetime import datetime, timezone
from pathlib import Path
import re
import unittest


def load_rules():
    directory = Path(__file__).resolve().parents[1] / "genlayer"
    scope = {"re": re, "datetime": datetime, "timezone": timezone}
    for name in ("football_resolver.py", "football_half_time.py"):
        path = directory / name
        source = ast.parse(path.read_text())
        funcs = [node for node in source.body if isinstance(node, (ast.Assign, ast.FunctionDef))]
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
        return RULES["normalize"](RULES["read_match"](data, KICKOFF, 337, 382))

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

    def test_league_ids_match_the_importer_and_litvm(self):
        root = Path(__file__).resolve().parents[1]
        catalog = json.loads((root / "shared" / "leagues.json").read_text())
        self.assertEqual(RULES["LEAGUES"], tuple(league["slug"] for league in catalog))
        self.assertEqual(set(RULES["TOURNAMENTS"]), {league["slug"] for league in catalog if league.get("tournament")})
        source = (root / "contracts" / "SportsHub.sol").read_text()
        self.assertEqual(len(catalog), int(re.search(r"COMPETITION_COUNT = (\d+);", source)[1]))

    def test_knockout_regulation_score_excludes_extra_time_and_shootout(self):
        fixture = copy.deepcopy(MATCH)
        fixture["status"]["type"]["name"] = "STATUS_FINAL_PEN"
        away, home = fixture["competitors"]
        home["score"], away["score"] = "3", "3"
        home["shootoutScore"], away["shootoutScore"] = 4.0, 2.0
        home["linescores"] = [{"displayValue": str(n)} for n in (2, 0, 0, 1, 4)]
        away["linescores"] = [{"displayValue": str(n)} for n in (0, 2, 0, 1, 2)]
        board = copy.deepcopy(fixture)
        for team in board["competitors"]:
            del team["linescores"]
        self.assertEqual(self.normalize(fixture), (KICKOFF, 1, 2, 2))
        signature = RULES["read_match"]
        evidence = signature(fixture, KICKOFF, 337, 382)
        corroborates = RULES["corroborates_match"]
        self.assertTrue(corroborates(board, evidence, KICKOFF, 337, 382))
        board_home = board["competitors"][1]
        board_home["linescores"] = [{"value": float(n)} for n in (2, 0, 0, 1, 4)]
        self.assertTrue(corroborates(board, evidence, KICKOFF, 337, 382))
        board_home["linescores"] = [{"value": n} for n in (2, 1, 0, 0, 4)]
        self.assertFalse(corroborates(board, evidence, KICKOFF, 337, 382))
        board_home["linescores"][0]["displayValue"] = "1"
        with self.assertRaises(ValueError):
            corroborates(board, evidence, KICKOFF, 337, 382)
        board["competitors"][1]["shootoutScore"] = 5
        self.assertFalse(corroborates(board, evidence, KICKOFF, 337, 382))
        board["competitors"][1]["shootoutScore"] = 4.5
        with self.assertRaises(ValueError):
            signature(board, KICKOFF, 337, 382)
        home["linescores"][-1]["displayValue"] = "5"
        with self.assertRaises(ValueError):
            self.normalize(fixture)

    def test_postponement_and_rescheduling(self):
        fixture = copy.deepcopy(MATCH)
        fixture["status"]["type"]["name"] = "STATUS_POSTPONED"
        self.assertEqual(self.normalize(fixture), (KICKOFF, 2, 0, 0))
        fixture["date"] = "2026-12-05T21:00Z"
        self.assertEqual(self.normalize(fixture), (KICKOFF + 3600, 2, 0, 0))

    def test_a_reported_interruption_must_agree_and_wait_for_the_void_window(self):
        abandoned = copy.deepcopy(MATCH)
        abandoned["status"]["type"]["name"] = "STATUS_ABANDONED"
        cancelled = copy.deepcopy(abandoned)
        cancelled["status"]["type"]["name"] = "STATUS_CANCELED"
        evidence = RULES["read_match"](abandoned, KICKOFF, 337, 382)
        self.assertFalse(RULES["corroborates_match"](cancelled, evidence, KICKOFF, 337, 382))
        self.assertFalse(RULES["corroborates_match"](MATCH, evidence, KICKOFF, 337, 382))
        eligible = RULES["adjudicable_status"]
        self.assertTrue(eligible(1, 5400))
        self.assertFalse(eligible(2, 86399))
        self.assertTrue(eligible(2, 86400))
        signature = f"STATUS_ABANDONED:{KICKOFF}"
        observed = KICKOFF + 86400
        stored = f"{observed}|{signature}"
        self.assertEqual(RULES["same_void_since"](stored, signature), observed)
        self.assertEqual(RULES["same_void_since"](stored, f"STATUS_CANCELED:{KICKOFF}"), 0)

    def test_scoreboard_covers_both_adjacent_local_dates(self):
        self.assertEqual(RULES["scoreboard_dates"](1_796_517_000), ("20261206", "20261205", "20261207"))
        self.assertEqual(RULES["scoreboard_dates"](1_798_761_600), ("20270101", "20261231", "20270102"))

    def test_scoreboard_requires_matching_league_and_unique_event(self):
        event = {"id": "10", "competitions": [{"id": "10", **MATCH}]}
        board = {"leagues": [{"slug": "usa.1"}], "events": []}
        find_event = RULES["scoreboard_event"]
        self.assertIsNone(find_event(board, "usa.1", 10))
        board["events"] = [event]
        self.assertEqual(find_event(board, "usa.1", 10), event["competitions"][0])
        with self.assertRaises(ValueError):
            find_event(board, "eng.1", 10)
        board["events"].append(event)
        with self.assertRaises(ValueError):
            find_event(board, "usa.1", 10)

    def test_selections_and_combinations(self):
        wins = RULES["outcomes"]
        self.assertTrue(wins([100, 203, 300], 2, 1))
        self.assertFalse(wins([100, 213, 300], 2, 1))
        self.assertTrue(wins([401], 0, 1))
        self.assertTrue(wins([501], 0, 1))
        self.assertFalse(wins([501], 1, 1))
        self.assertTrue(wins([611, 701], 0, 1))
        self.assertTrue(wins([402, 701], 0, 2))
        self.assertTrue(wins([100, 202, 214, 300, 421, 501, 602, 712], 2, 1))
        self.assertFalse(wins([100, 202, 214, 300, 421, 501, 602, 712], 3, 1))
        with self.assertRaises(ValueError):
            wins([100, 101], 2, 1)
        with self.assertRaises(ValueError):
            wins([203, 213], 2, 1)
        with self.assertRaises(ValueError):
            wins([100, 202, 214, 300, 421, 501, 602, 712, 611], 2, 1)


class HalfTimeEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.match = copy.deepcopy(MATCH)
        self.away, self.home = self.match["competitors"]
        self.away["linescores"] = [{"displayValue": "0"}, {"displayValue": "1"}]
        self.home["linescores"] = [{"displayValue": "1"}, {"displayValue": "1"}]
        self.data = {"keyEvents": [self.goal(1, 1, 337), self.marker("halftime", 1), self.goal(2, 2, 337),
                                   self.goal(3, 2, 382), self.marker("end-regular-time", 2)]}

    @staticmethod
    def goal(id, period, team):
        return {"id": str(id), "type": {"type": "goal"}, "period": {"number": period},
                "team": {"id": str(team)}, "scoringPlay": True}

    @staticmethod
    def marker(name, period):
        return {"type": {"type": name}, "period": {"number": period}}

    def normalize(self, scoreboard=None):
        evidence = RULES["read_match"](self.match, KICKOFF, 337, 382)
        if scoreboard is None:
            scoreboard = copy.deepcopy(self.match)
            for team in scoreboard["competitors"]:
                del team["linescores"]
        return RULES["normalized_half_time"](self.data, scoreboard, evidence, KICKOFF, 337, 382)

    def test_first_half_score_is_separate_from_regulation(self):
        self.assertEqual(self.normalize(), f"{KICKOFF}|1|0|2|1")
        self.assertEqual(self.normalize(self.match), f"{KICKOFF}|1|0|2|1")

    def test_missing_markers_and_replayed_goals_fail_closed(self):
        events = self.data["keyEvents"]
        marker = events.pop(1)
        with self.assertRaisesRegex(ValueError, "boundaries unavailable"):
            self.normalize()
        events.insert(1, marker)
        events.insert(1, self.goal(1, 1, 337))
        with self.assertRaisesRegex(ValueError, "duplicate goal"):
            self.normalize()

    def test_inconsistent_goal_periods_and_scoreboard_values_fail_closed(self):
        scoreboard = copy.deepcopy(self.match)
        scoreboard["competitors"][1]["linescores"] = [{"value": 0}, {"value": 2}]
        with self.assertRaisesRegex(ValueError, "scoreboard period scores disagree"):
            self.normalize(scoreboard)
        self.data["keyEvents"][0]["period"]["number"] = 2
        with self.assertRaisesRegex(ValueError, "goal timeline disagree"):
            self.normalize()
        self.match["status"]["type"]["completed"] = False
        with self.assertRaisesRegex(ValueError, "No completed regulation score"):
            self.normalize()

    def test_extra_time_and_shootout_never_count_as_regulation(self):
        self.match["status"]["type"]["name"] = "STATUS_FINAL_PEN"
        self.home["score"], self.away["score"] = "3", "3"
        self.home["shootoutScore"], self.away["shootoutScore"] = 5, 4
        self.away["linescores"].extend({"value": value} for value in (0, 2, 4))
        self.home["linescores"].extend({"value": value} for value in (1, 0, 5))
        self.data["keyEvents"].extend((self.goal(4, 3, 337), self.goal(5, 4, 382), self.goal(6, 4, 382), self.goal(7, 5, 337)))
        self.assertEqual(self.normalize(), f"{KICKOFF}|1|0|2|1")


if __name__ == "__main__":
    unittest.main()
