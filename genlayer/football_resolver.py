# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
import json
import re
from datetime import datetime, timezone

from genlayer import *


LEAGUES = (
    "eng.1", "esp.1", "ger.1", "ita.1", "fra.1", "eng.2", "ned.1", "por.1", "usa.1", "bra.1",
    "uefa.champions", "uefa.europa", "uefa.europa.conf", "eng.fa", "eng.league_cup", "ger.dfb_pokal",
    "esp.copa_del_rey", "ita.coppa_italia", "sco.1", "ger.2", "esp.2", "ita.2", "fra.2", "ned.2",
    "mex.1", "arg.1", "tur.1", "bel.1", "aus.1", "eng.w.1", "usa.nwsl", "fifa.world", "uefa.euro",
    "conmebol.libertadores", "rsa.1", "nga.1", "caf.nations", "caf.champions", "ksa.1", "uefa.nations",
)
TOURNAMENTS = (
    "uefa.champions", "uefa.europa", "uefa.europa.conf", "eng.fa", "eng.league_cup", "ger.dfb_pokal",
    "esp.copa_del_rey", "ita.coppa_italia", "fifa.world", "uefa.euro", "conmebol.libertadores",
    "caf.nations", "caf.champions", "uefa.nations",
)
ENDPOINT = "https://site.api.espn.com/apis/site/v2/sports/soccer/"
HEADERS = {"Accept": "application/json", "User-Agent": "curl/8.5.0 (Glovaryn validator)"}
VOID_STATUSES = ("STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_CANCELLED", "STATUS_ABANDONED")
VOID_GRACE = 86400
VOID_RECHECK = 900
REGULATION = "STATUS_FULL_TIME"
EXTRA_TIME = "STATUS_FINAL_AET"
PENALTIES = "STATUS_FINAL_PEN"


def number(value: object, limit: int) -> int:
    text = str(value)
    if not re.fullmatch(r"[0-9]{1,20}", text) or int(text) > limit:
        raise ValueError("Invalid integer in evidence")
    return int(text)


def score_number(value: object) -> int:
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return number(value, 99)


def match_competition(data: dict, event: int) -> dict:
    comps = data["competitions"]
    if number(data["id"], 2**64 - 1) != event or len(comps) != 1:
        raise ValueError("Wrong event or ambiguous competition")
    if number(comps[0]["id"], 2**64 - 1) != event:
        raise ValueError("Competition ID mismatch")
    return comps[0]


def scoreboard_dates(kickoff: int) -> tuple:
    # Scoreboards may file an event under its local calendar date.
    return tuple(datetime.fromtimestamp(kickoff + offset, timezone.utc).strftime("%Y%m%d")
                 for offset in (0, -86400, 86400))


def scoreboard_event(board: dict, slug: str, event: int) -> dict | None:
    if not any(league.get("slug") == slug for league in board["leagues"]):
        raise ValueError("Wrong scoreboard league")
    matches = [item for item in board["events"] if str(item.get("id")) == str(event)]
    if len(matches) > 1:
        raise ValueError("Ambiguous scoreboard event")
    return match_competition(matches[0], event) if matches else None


def read_match(comp: dict, kickoff: int, home_id: int, away_id: int) -> tuple:
    dt = datetime.fromisoformat(comp["date"].replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("Missing UTC offset")
    observed_kickoff = int(dt.timestamp())
    teams = comp["competitors"]
    by_side = {team["homeAway"]: team for team in teams}
    if len(teams) != 2 or set(by_side) != {"home", "away"}:
        raise ValueError("Invalid competitor sides")
    home, away = by_side["home"], by_side["away"]
    if number(home["team"]["id"], 2**32 - 1) != home_id or number(away["team"]["id"], 2**32 - 1) != away_id:
        raise ValueError("Competitor identity mismatch")
    state = comp["status"]["type"]
    label = state["name"]
    if label in VOID_STATUSES or observed_kickoff != kickoff:
        reason = "STATUS_CANCELED" if label == "STATUS_CANCELLED" else label if label in VOID_STATUSES else "RESCHEDULED"
        return (observed_kickoff, reason, 0, 0, None, None), home, away
    if label not in (REGULATION, EXTRA_TIME, PENALTIES) or state["state"] != "post" or state["completed"] is not True:
        return (observed_kickoff, "PENDING", 0, 0, None, None), home, away
    home_pens, away_pens = home.get("shootoutScore"), away.get("shootoutScore")
    if label == PENALTIES:
        home_pens, away_pens = score_number(home_pens), score_number(away_pens)
        if home_pens == away_pens:
            raise ValueError("Incomplete shootout")
    elif home_pens is not None or away_pens is not None:
        return (observed_kickoff, "PENDING", 0, 0, None, None), home, away
    signature = (observed_kickoff, label, score_number(home["score"]), score_number(away["score"]), home_pens, away_pens)
    return signature, home, away


def scoring_periods(team: dict, final: int, phase: str, shootout: int | None) -> list:
    periods = team.get("linescores")
    expected = (4,) if phase == EXTRA_TIME else (3, 5)
    if not isinstance(periods, list) or len(periods) not in expected:
        raise ValueError("Regulation periods unavailable")
    goals = []
    for period in periods:
        goals_in_period = score_number(period.get("displayValue", period.get("value")))
        if "value" in period and score_number(period["value"]) != goals_in_period:
            raise ValueError("Conflicting period values")
        goals.append(goals_in_period)
    if phase == PENALTIES and goals.pop() != shootout:
        raise ValueError("Shootout count does not match the reported total")
    if sum(goals) != final:
        raise ValueError("Period counts do not match the reported total")
    return goals


def corroborates_periods(summary: dict, board: dict, final: int, phase: str, shootout: int | None) -> bool:
    if board.get("linescores") in (None, []):
        return True
    return scoring_periods(summary, final, phase, shootout) == scoring_periods(board, final, phase, shootout)


def corroborates_match(comp: dict, evidence: tuple, kickoff: int, home_id: int, away_id: int) -> bool:
    signature, home, away = evidence
    board_signature, board_home, board_away = read_match(comp, kickoff, home_id, away_id)
    if board_signature != signature:
        return False
    _, phase, home_final, away_final, home_pens, away_pens = signature
    if phase not in (EXTRA_TIME, PENALTIES):
        return True
    return (corroborates_periods(home, board_home, home_final, phase, home_pens) and
            corroborates_periods(away, board_away, away_final, phase, away_pens))


def normalize(evidence: tuple) -> tuple:
    signature, home, away = evidence
    observed, phase, home_final, away_final, home_pens, away_pens = signature
    if phase in VOID_STATUSES or phase == "RESCHEDULED":
        return observed, 2, 0, 0
    if phase == "PENDING":
        return observed, 0, 0, 0
    if phase == REGULATION:
        return observed, 1, home_final, away_final
    return (observed, 1, sum(scoring_periods(home, home_final, phase, home_pens)[:2]),
            sum(scoring_periods(away, away_final, phase, away_pens)[:2]))


def adjudicable_status(status: int, elapsed: int) -> bool:
    return status == 1 or status == 2 and elapsed >= VOID_GRACE


def same_void_since(record: str, reason: str) -> int:
    if not record:
        return 0
    observed, previous = record.split("|", 1)
    return int(observed) if previous == reason else 0


def outcomes(legs: list, home: int, away: int) -> bool:
    result = 0 if home > away else 1 if home == away else 2
    if not 1 <= len(legs) <= 8:
        raise ValueError("Invalid leg count")
    markets = set()
    matched = True
    for leg in legs:
        family, value = divmod(int(leg), 100)
        market = (family, value % 10 if family in (2, 6, 7) else 0)
        if market in markets:
            raise ValueError("Duplicate market")
        markets.add(market)
        if family in (1, 5) and value <= 2:
            leg_matches = (result == value) if family == 1 else (result != value)
        elif family == 3 and value <= 1:
            leg_matches = (home > 0 and away > 0) == (value == 0)
        elif family == 4 and value // 10 <= 6 and value % 10 <= 6:
            leg_matches = home == value // 10 and away == value % 10
        elif family in (2, 6, 7) and value in (1, 2, 3, 4, 5, 11, 12, 13, 14, 15):
            score = home + away if family == 2 else home if family == 6 else away
            leg_matches = score >= value if value < 10 else score < value - 10
        else:
            raise ValueError("Unrecognized leg")
        matched = matched and leg_matches
    return matched


def fixture_key(hub: str, fixture_id: int, league: int, event: int, kickoff: int, home_id: int, away_id: int) -> str:
    return f"{hub.lower()}:{fixture_id}:{league}:{event}:{kickoff}:{home_id}:{away_id}"


class GlovarynFootballResolver(gl.Contract):
    scores: TreeMap[str, str]
    void_observations: TreeMap[str, str]

    def __init__(self):
        pass

    @gl.public.view
    def brand(self) -> str:
        return "Glovaryn"

    @gl.public.view
    def competition_count(self) -> u8:
        return u8(len(LEAGUES))

    @gl.public.view
    def score(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32) -> str:
        return self.scores.get(fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id), "")

    @gl.public.view
    def void_observation(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32) -> str:
        return self.void_observations.get(fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id), "")

    @gl.public.view
    def decision(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32, legs: DynArray[u16]) -> u8:
        record = self.scores.get(fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id), "")
        if not record:
            return u8(0)
        _, status, home, away = map(int, record.split("|"))
        if status == 2:
            return u8(3)
        return u8(1 if outcomes(list(legs), home, away) else 2)

    def _unresolved_fixture(self, hub: str, fixture_id: int, league: int, event: int, kickoff: int,
                            home_id: int, away_id: int, now: int) -> str:
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", hub) or fixture_id == 0 or league >= len(LEAGUES):
            raise gl.vm.UserError("Invalid fixture identity")
        if event == 0 or home_id == 0 or away_id == 0 or home_id == away_id:
            raise gl.vm.UserError("Invalid event or teams")
        if now < kickoff + 5400 or now >= kickoff + 604800:
            raise gl.vm.UserError("Outside sports adjudication window")
        key = fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id)
        if self.scores.get(key, ""):
            raise gl.vm.UserError("Fixture already adjudicated")
        return key

    def _agreed_evidence(self, league: int, event: int, kickoff: int, home_id: int, away_id: int, now: int) -> str:
        slug = LEAGUES[league]

        def agree_score() -> str:
            try:
                summary = gl.nondet.web.get(f"{ENDPOINT}{slug}/summary?event={event}", headers=HEADERS)
                if summary.status != 200 or not summary.body or len(summary.body) > 2_000_000:
                    return ""
                header = json.loads(summary.body)["header"]
                if header["league"]["slug"] != slug or header["league"]["isTournament"] is not (slug in TOURNAMENTS):
                    return ""
                match = match_competition(header, event)
                evidence = read_match(match, kickoff, home_id, away_id)
                observed_kickoff, status, home, away = normalize(evidence)
                if not adjudicable_status(status, now - kickoff):
                    return ""
                for date in scoreboard_dates(observed_kickoff):
                    scoreboard = gl.nondet.web.get(f"{ENDPOINT}{slug}/scoreboard?dates={date}", headers=HEADERS)
                    if scoreboard.status != 200 or not scoreboard.body or len(scoreboard.body) > 2_000_000:
                        return ""
                    comp = scoreboard_event(json.loads(scoreboard.body), slug, event)
                    if comp is None:
                        continue
                    if not corroborates_match(comp, evidence, kickoff, home_id, away_id):
                        return ""
                    return f"{observed_kickoff}|{status}|{home}|{away}|{evidence[0][1]}"
                return ""
            except Exception:
                return ""

        record = gl.eq_principle.strict_eq(agree_score)
        if not record:
            raise gl.vm.UserError("Final regulation score unavailable or inconsistent. Retry later.")
        return record

    @gl.public.write
    def observe_void(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32) -> str:
        now = int(datetime.now(timezone.utc).timestamp())
        key = self._unresolved_fixture(hub, fixture_id, league, event, kickoff, home_id, away_id, now)
        if now < kickoff + VOID_GRACE:
            raise gl.vm.UserError("The interruption waiting period is still open")
        observed, status, _, _, reason = self._agreed_evidence(league, event, kickoff, home_id, away_id, now).split("|")
        if status != "2":
            raise gl.vm.UserError("Both sources must report the same interruption")
        signature = f"{reason}:{observed}"
        first = same_void_since(self.void_observations.get(key, ""), signature)
        result = f"{first or now}|{signature}"
        self.void_observations[key] = result
        return result

    @gl.public.write
    def resolve(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32) -> str:
        now = int(datetime.now(timezone.utc).timestamp())
        key = self._unresolved_fixture(hub, fixture_id, league, event, kickoff, home_id, away_id, now)
        record, reason = self._agreed_evidence(league, event, kickoff, home_id, away_id, now).rsplit("|", 1)
        observed, status, _, _ = record.split("|")
        if status == "2":
            first = same_void_since(self.void_observations.get(key, ""), f"{reason}:{observed}")
            if not first or now < first + VOID_RECHECK:
                raise gl.vm.UserError("A second matching interruption observation is required")
        self.scores[key] = record
        return record
