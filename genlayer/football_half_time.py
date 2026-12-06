# Packaged with the shared evidence helpers from football_resolver.py for Studio.


def half_time_periods(team: dict, final: int, phase: str, shootout: int | None) -> list:
    if phase != REGULATION:
        return scoring_periods(team, final, phase, shootout)
    periods = team.get("linescores")
    if not isinstance(periods, list) or len(periods) != 2:
        raise ValueError("Both regulation periods are required")
    goals = []
    for period in periods:
        value = score_number(period.get("displayValue", period.get("value")))
        if "value" in period and score_number(period["value"]) != value:
            raise ValueError("Conflicting period values")
        goals.append(value)
    if sum(goals) != final:
        raise ValueError("Period scores do not add up to the final score")
    return goals


def timeline_periods(events: list, home_id: int, away_id: int) -> dict:
    if not isinstance(events, list) or not 2 <= len(events) <= 1024:
        raise ValueError("Regulation event timeline unavailable")
    goals = {home_id: [0, 0], away_id: [0, 0]}
    markers = set()
    seen_goals = set()
    for event in events:
        kind = event["type"]["type"]
        if kind in ("halftime", "end-regular-time"):
            period = number(event["period"]["number"], 2)
            if (kind, period) not in (("halftime", 1), ("end-regular-time", 2)) or period in markers:
                raise ValueError("Conflicting regulation timeline boundaries")
            markers.add(period)
        if event.get("scoringPlay") is not True:
            continue
        period = number(event["period"]["number"], 5)
        if period > 2:
            continue
        scoring_team = number(event["team"]["id"], 2**32 - 1)
        goal_id = number(event["id"], 2**64 - 1)
        if period == 0 or goal_id == 0 or goal_id in seen_goals or scoring_team not in goals:
            raise ValueError("Unverifiable or duplicate goal in the regulation timeline")
        seen_goals.add(goal_id)
        goals[scoring_team][period - 1] += 1
    if markers != {1, 2}:
        raise ValueError("Regulation timeline boundaries unavailable")
    return goals


def normalized_half_time(data: dict, board: dict, evidence: tuple, kickoff: int, home_id: int, away_id: int) -> str:
    signature, home, away = evidence
    observed, phase, home_final, away_final, home_pens, away_pens = signature
    if phase not in (REGULATION, EXTRA_TIME, PENALTIES):
        raise ValueError("No completed regulation score for this fixture")
    board_signature, board_home, board_away = read_match(board, kickoff, home_id, away_id)
    if board_signature != signature:
        raise ValueError("The match summary and scoreboard disagree")
    home_periods = half_time_periods(home, home_final, phase, home_pens)
    away_periods = half_time_periods(away, away_final, phase, away_pens)
    for team, periods, final, shootout in ((board_home, home_periods, home_final, home_pens),
                                            (board_away, away_periods, away_final, away_pens)):
        if team.get("linescores") not in (None, []) and half_time_periods(team, final, phase, shootout) != periods:
            raise ValueError("The match summary and scoreboard period scores disagree")
    event_scores = timeline_periods(data.get("keyEvents"), home_id, away_id)
    if event_scores[home_id] != home_periods[:2] or event_scores[away_id] != away_periods[:2]:
        raise ValueError("Period scores and the goal timeline disagree")
    return f"{observed}|{home_periods[0]}|{away_periods[0]}|{sum(home_periods[:2])}|{sum(away_periods[:2])}"


class GlovarynHalfTimeResolver(gl.Contract):
    scores: TreeMap[str, str]

    def __init__(self):
        pass

    @gl.public.view
    def brand(self) -> str:
        return "Glovaryn"

    @gl.public.view
    def competition_count(self) -> u8:
        return u8(len(LEAGUES))

    @gl.public.view
    def half_time_score(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32) -> str:
        return self.scores.get(fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id), "")

    @gl.public.write
    def resolve_half_time(self, hub: str, fixture_id: u256, league: u8, event: u64, kickoff: u64, home_id: u32, away_id: u32) -> str:
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", hub) or fixture_id == 0 or league >= len(LEAGUES):
            raise gl.vm.UserError("Invalid fixture identity")
        if event == 0 or home_id == 0 or away_id == 0 or home_id == away_id:
            raise gl.vm.UserError("Invalid event or teams")
        elapsed = int(datetime.now(timezone.utc).timestamp()) - kickoff
        if not 5400 <= elapsed < 604800:
            raise gl.vm.UserError("Outside half-time adjudication window")
        key = fixture_key(hub, fixture_id, league, event, kickoff, home_id, away_id)
        if self.scores.get(key, ""):
            raise gl.vm.UserError("Half-time score already adjudicated")
        slug = LEAGUES[league]

        def agree_score() -> str:
            try:
                response = gl.nondet.web.get(f"{ENDPOINT}{slug}/summary?event={event}", headers=HEADERS)
                if response.status != 200 or not response.body or len(response.body) > 2_000_000:
                    return ""
                data = json.loads(response.body)
                header = data["header"]
                if header["league"]["slug"] != slug or header["league"]["isTournament"] is not (slug in TOURNAMENTS):
                    return ""
                evidence = read_match(match_competition(header, event), kickoff, home_id, away_id)
                if evidence[0][1] not in (REGULATION, EXTRA_TIME, PENALTIES):
                    return ""
                for date in scoreboard_dates(kickoff):
                    response = gl.nondet.web.get(f"{ENDPOINT}{slug}/scoreboard?dates={date}", headers=HEADERS)
                    if response.status != 200 or not response.body or len(response.body) > 2_000_000:
                        return ""
                    match = scoreboard_event(json.loads(response.body), slug, event)
                    if match is not None:
                        return normalized_half_time(data, match, evidence, kickoff, home_id, away_id)
                return ""
            except Exception:
                return ""

        record = gl.eq_principle.strict_eq(agree_score)
        if not record:
            raise gl.vm.UserError("Half-time score unavailable or inconsistent. Retry later.")
        self.scores[key] = record
        return record
