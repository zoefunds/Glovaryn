# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
import json
import re
from datetime import datetime, timezone

from genlayer import *


LEAGUES = ("eng.1", "esp.1", "ger.1", "ita.1", "fra.1", "eng.2", "ned.1", "por.1", "usa.1", "bra.1")
ENDPOINT = "https://site.api.espn.com/apis/site/v2/sports/soccer/"
HEADERS = {"Accept": "application/json", "User-Agent": "curl/8.5.0 (Z-Market validator)"}
VOID_STATUSES = ("STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_CANCELLED", "STATUS_ABANDONED")


def number(value: object, limit: int) -> int:
    text = str(value)
    if not re.fullmatch(r"[0-9]{1,20}", text) or int(text) > limit:
        raise ValueError("Invalid integer in evidence")
    return int(text)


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


def normalize(comp: dict, kickoff: int, home_id: int, away_id: int) -> tuple:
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
        return observed_kickoff, 2, 0, 0
    if label != "STATUS_FULL_TIME" or state["state"] != "post" or state["completed"] is not True:
        return observed_kickoff, 0, 0, 0
    if home.get("shootoutScore") is not None or away.get("shootoutScore") is not None:
        return observed_kickoff, 0, 0, 0
    return observed_kickoff, 1, number(home["score"], 99), number(away["score"], 99)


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


class FootballResolver(gl.Contract):
    scores: TreeMap[str, str]

    def __init__(self):
        pass

    @gl.public.view
    def score(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32) -> str:
        return self.scores.get(fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id), "")

    @gl.public.view
    def decision(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32, legs: DynArray[u16]) -> u8:
        record = self.scores.get(fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id), "")
        if not record:
            return u8(0)
        _, status, home, away = map(int, record.split("|"))
        if status == 2:
            return u8(3)
        return u8(1 if outcomes(list(legs), home, away) else 2)

    @gl.public.write
    def resolve(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32) -> str:
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", hub) or fixture_id == 0 or league >= len(LEAGUES):
            raise gl.vm.UserError("Invalid fixture identity")
        if event == 0 or home_id == 0 or away_id == 0 or home_id == away_id:
            raise gl.vm.UserError("Invalid event or teams")
        now = int(datetime.now(timezone.utc).timestamp())
        if now < kickoff + 5400 or now >= kickoff + 604800:
            raise gl.vm.UserError("Outside sports adjudication window")
        key = fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id)
        if self.scores.get(key, ""):
            raise gl.vm.UserError("Fixture already adjudicated")
        slug = LEAGUES[league]

        def agree_score() -> str:
            try:
                summary = gl.nondet.web.get(f"{ENDPOINT}{slug}/summary?event={event}", headers=HEADERS)
                if summary.status != 200 or not summary.body or len(summary.body) > 2_000_000:
                    return ""
                header = json.loads(summary.body)["header"]
                if header["league"]["slug"] != slug or header["league"]["isTournament"] is not False:
                    return ""
                initial = normalize(match_competition(header, event), kickoff, home_id, away_id)
                observed_kickoff, status, home, away = initial
                if status == 0:
                    return ""
                for date in scoreboard_dates(observed_kickoff):
                    scoreboard = gl.nondet.web.get(f"{ENDPOINT}{slug}/scoreboard?dates={date}", headers=HEADERS)
                    if scoreboard.status != 200 or not scoreboard.body or len(scoreboard.body) > 2_000_000:
                        return ""
                    comp = scoreboard_event(json.loads(scoreboard.body), slug, event)
                    if comp is None:
                        continue
                    if normalize(comp, kickoff, home_id, away_id) != initial:
                        return ""
                    return f"{observed_kickoff}|{status}|{home}|{away}"
                return ""
            except Exception:
                return ""

        record = gl.eq_principle.strict_eq(agree_score)
        if not record:
            raise gl.vm.UserError("Final regulation score unavailable or inconsistent. Retry later.")
        self.scores[key] = record
        return record
