"""
Recruitment Analytics tab of the Pathways Overall Dashboard (2026-12-03).

One tab with two parts, from the management requirement "Overall Dashboard –
Analytics & Hiring Funnel Enhancement":

  1. Analytics & Hiring Funnel — unit distribution, time to hire, registration
     average and trend, most / least applied unit (with their jobs), age groups
     and recruiter performance.
  2. Offer Stage Analytics — offers per unit, offer status, gender, median offer
     cycle, source of information and posting location.

Own filters (the page filter bar steps aside on this tab): a date range and
one unit or all units. Each block says which date it is counted on:

  - registrations, jobs, age groups  → application date in the range
  - offers and time to hire          → the day the offer was made in the range
  - recruiter performance            → Application Status changes made in the range

Nothing new is stored. Everything is read through the same permission-scoped
queries as the rest of the dashboard (`_progs` / `_scoped`), and dates come
from the Application Status change history (Version) exactly as the existing
offer charts do: the offer day is the first change into an offer status, and
when no change is recorded the day the record was last updated is used (and
flagged as an estimate). Client values (unit, dates) are validated and only
ever bound as SQL parameters.
"""

import hashlib
import re
from io import BytesIO

import frappe
from frappe.utils import add_days, cint, getdate, nowdate

from ms_calendar.ms_calendar.page.pathways_overall_dashboard.pathways_overall_dashboard import (
    OFFER_GROUPS,
    PROGRAM_KEYS,
    PROGRAMS,
    STATUS,
    _can_prog,
    _can_read,
    _col,
    _full_names,
    _median,
    _parse_filters,
    _person,
    _progs,
    _scoped,
    _stage,
    _state_of,
    _status_key,
    _tally,
)

CACHE_SECONDS = 600
CACHE_KEY = "pathways_overall:insights:v5:"
SYSTEM_USERS = {"Administrator", "Guest"}
# Offer status as management reads it (Mercy's four categories) ← OFFER_GROUPS keys.
OFFER_STATUS = [("awaiting", "Offered"), ("accepted", "Accepted"), ("declined", "Declined"), ("joined", "Joined")]
TALLY_KEYS = ["new", "select", "process", "offer", "joined", "reject"]


# ── small helpers ──────────────────────────────────────────────────────────

def _range(from_date, to_date):
    """Validated (from, to) dates; default = the last 30 days. A reversed range is swapped."""
    today = getdate(nowdate())
    try:
        fd = getdate(from_date) if from_date else add_days(today, -29)
        td = getdate(to_date) if to_date else today
    except Exception:
        fd, td = add_days(today, -29), today
    if fd > td:
        fd, td = td, fd
    return fd, td


def _unit(unit):
    return unit if unit in PROGRAM_KEYS else ""


def _status_rx(field):
    tok = r'("(?:[^"\\]|\\.)*"|null)'
    return re.compile(r'\[\s*"' + re.escape(field) + r'"\s*,\s*' + tok + r'\s*,\s*' + tok + r'\s*\]')


def _parse_change(rx, data):
    """(from, to) of the Application Status change in one Version's JSON slice, or None."""
    m = rx.search(data or "")
    if not m:
        return None
    try:
        frm, to = (frappe.parse_json(x) for x in m.groups())
    except Exception:
        return None
    frm, to = frm or "", to or ""
    return None if frm == to else (frm, to)


def _version_slice(field):
    """Only a short slice of each Version's JSON (around the status change) leaves the database."""
    return f"SUBSTRING(v.data, GREATEST(1, LOCATE({frappe.db.escape(chr(34) + field + chr(34))}, v.data) - 1), 400)"


def _changes(pg, names):
    """{docname: [(date, from, to), …]} oldest first — every Application Status change of these registrations."""
    field = pg.cfg["status"]
    rx = _status_rx(field)
    out = {}
    names = list(names)
    for i in range(0, len(names), 1000):
        for v in frappe.db.sql(
                f"""SELECT v.docname, v.creation, {_version_slice(field)} AS data
                    FROM `tabVersion` v
                    WHERE v.ref_doctype = %(dt)s AND v.docname IN %(names)s AND v.data LIKE %(like)s
                    ORDER BY v.creation""",
                {"dt": pg.cfg["reg"], "names": tuple(names[i:i + 1000]), "like": f'%"{field}"%'}, as_dict=True):
            ch = _parse_change(rx, v.data)
            if ch:
                out.setdefault(v.docname, []).append((getdate(v.creation), ch[0], ch[1]))
    return out


def _stats(vals):
    """[days, …] → {median, avg, n} (None when empty)."""
    vals = [v for v in vals if v is not None]
    if not vals:
        return {"median": None, "avg": None, "n": 0}
    return {"median": _median(vals), "avg": round(sum(vals) / len(vals), 1), "n": len(vals)}


def _days(a, b):
    """Whole days from a to b (never negative), or None."""
    if not a or not b:
        return None
    return max(0, (getdate(b) - getdate(a)).days)


def _place(text):
    """'Itki, Ranchi, Jharkhand, India' → 'Itki, Ranchi, Jharkhand' (the country adds nothing here)."""
    t = re.sub(r"\s+", " ", (text or "").strip()).strip(", ")
    return re.sub(r",\s*india$", "", t, flags=re.I).strip(", ")


def _letters(pg, names):
    """
    {registration id: {"loc", "sent", "decided"}} from the records that hold
    the real offer dates of these applicants: Field Document Collection
    (offer sent / accepted / rejected on), then the Offer Letters (Common
    Offer Letter.applicant_id, Fellowship / Field Offer Letter.candidate_id),
    which win when both exist. The latest record wins. Readable ones only.
    """
    out = {}
    names = tuple(names)
    if not names:
        return out
    specs = [
        ("Field Document Collection", "applicant_id", [], ["offer_sent_on"], ["date_of_accepting", "date_of_rejecting"]),
        ("Field Offer Letter", "candidate_id", ["partner_location1", "work_location"], ["offer_date"], []),
        ("Common Offer Letter", "applicant_id", ["partner_location1", "job_location", "work_location"],
         ["offer_sent_on", "offer_date"], ["date_of_accepting", "date_of_rejecting"]),
        ("Fellowship Offer Letter", "candidate_id", ["partner_location1", "work_location"], ["offer_date"], []),
    ]
    for dt, link, locs, sent, decided in specs:
        if not frappe.db.exists("DocType", dt) or not _can_read(dt) or not frappe.get_meta(dt).has_field(link):
            continue
        sql, present = _scoped(dt, ["name", "creation", link] + locs + sent + decided)
        loc = "COALESCE(" + ", ".join([f"NULLIF(TRIM({_col('x', f, present)}), '')" for f in locs] + ["NULL"]) + ")"
        snt = "COALESCE(" + ", ".join([f"DATE({_col('x', f, present)})" for f in sent] + ["NULL"]) + ")"
        dcd = "COALESCE(" + ", ".join([f"DATE({_col('x', f, present)})" for f in decided] + ["NULL"]) + ")"
        for i in range(0, len(names), 1000):
            for r in frappe.db.sql(
                    f"""SELECT x.`{link}` AS id, {loc} AS loc, {snt} AS sent, {dcd} AS decided
                        FROM ({sql}) x WHERE x.`{link}` IN %(names)s ORDER BY x.creation""",
                    {"names": names[i:i + 1000]}, as_dict=True):
                cur = out.setdefault(r.id, {"loc": None, "sent": None, "decided": None})
                for k in ("loc", "sent", "decided"):
                    if r[k]:
                        cur[k] = r[k]
    return out


# ── the data ───────────────────────────────────────────────────────────────

def _earliest(unit):
    """First application date in the units this user can see (the start of "All time")."""
    days = []
    for pg in _progs(_parse_filters(programs=[unit] if unit else PROGRAM_KEYS)):
        w, p = pg.where()
        d = frappe.db.sql(f"SELECT MIN({pg.adate}) FROM ({pg.reg_sql}) r WHERE {w}", p)[0][0]
        if d:
            days.append(getdate(d))
    return min(days) if days else getdate(nowdate())


@frappe.whitelist()
def get_insights(from_date=None, to_date=None, unit=None, refresh=0, all_time=0):
    unit = _unit(unit)
    if cint(all_time):
        from_date, to_date = _earliest(unit), nowdate()
    fd, td = _range(from_date, to_date)
    key = CACHE_KEY + hashlib.sha1(frappe.as_json([frappe.session.user, unit, str(fd), str(td)]).encode()).hexdigest()
    if not cint(refresh):
        hit = frappe.cache.get_value(key)
        if hit:
            return hit
    out = _insights(fd, td, unit)
    out["generated_at"] = frappe.utils.now()
    out["all_time"] = cint(all_time)
    frappe.cache.set_value(key, out, expires_in_sec=CACHE_SECONDS)
    return out


def _insights(fd, td, unit):
    programs = [unit] if unit else PROGRAM_KEYS
    # Registrations in the period (application date) …
    dated = _progs(_parse_filters(programs=programs, from_date=str(fd), to_date=str(td)))
    # … and the same units with no date limit: offers and status changes are dated on their own.
    undated = {pg.key: pg for pg in _progs(_parse_filters(programs=programs))}
    units, jobs, ages, trend, srcs, depts = [], [], [], {}, [], []
    for pg in dated:
        units.append(_unit_block(pg, jobs, ages, trend, srcs, depts))
    offers, tth = [], []
    for pg in dated:
        if pg.key in undated:
            o, t = _offer_block(undated[pg.key], fd, td)
            offers += o
            tth.append(t)
    recruiters = _recruiters([undated[pg.key] for pg in dated if pg.key in undated], fd, td)
    fy = _fy_months(programs, td)
    return {
        "from_date": str(fd), "to_date": str(td), "unit": unit, "days": (td - fd).days + 1,
        "units_available": [{"key": c["key"], "label": c["unit_label"]} for c in PROGRAMS if _can_prog(c)],
        "units": units,
        "trend": trend,
        "fy": fy,
        "jobs": jobs,
        "ages": ages,
        "time_to_hire": tth,
        "offers": offers,
        "offer_status": [{"key": k, "label": lbl} for k, lbl in OFFER_STATUS],
        "recruiters": recruiters,
        "tally_groups": TALLY_KEYS,
        # Every source / department each unit's registration form offers (read from the
        # site itself, so the page lists exactly what the live form lists, even with 0).
        "source_options": {pg.key: _source_options(pg.cfg) for pg in dated},
        "departments": {pg.key: _departments(pg.cfg) for pg in dated},
        "reg_sources": srcs,
        "reg_departments": depts,
    }


def _source_options(cfg):
    """The choices of the form's "how did you hear about us" Select field(s), in form order."""
    meta, out = frappe.get_meta(cfg["reg"]), []
    for f in (cfg.get("source"), cfg.get("source_alt")):
        df = meta.get_field(f) if f else None
        if df and df.fieldtype == "Select":
            for o in (df.options or "").split("\n"):
                o = o.strip()
                if o and o.lower() not in {x.lower() for x in out}:
                    out.append(o)
    return out


def _departments(cfg):
    """Recruitment Departments that belong to this unit (looked up once per request)."""
    memo = getattr(frappe.local, "_ins_departments", None)
    if memo is None:
        memo = frappe.local._ins_departments = {}
    if cfg["unit_label"] not in memo:
        memo[cfg["unit_label"]] = frappe.get_all("Recruitment Department", filters={"unit": cfg["unit_label"]},
                                                 pluck="name", order_by="name asc")
    return memo[cfg["unit_label"]]


def _src_expr(pg):
    """Source answer on `r` ('' = not given); Enablers' Finance web form fills a second field."""
    src = _col("r", pg.cfg.get("source"), pg.reg_fields)
    alt = _col("r", pg.cfg.get("source_alt"), pg.reg_fields)
    if alt == "NULL":
        return f"IFNULL(TRIM({src}), '')"
    return f"IFNULL(COALESCE(NULLIF(TRIM({src}), ''), TRIM({alt})), '')"


def _dept_expr(pg):
    return f"IFNULL(TRIM({_col('r', pg.cfg.get('subunit'), pg.reg_fields)}), '')"


def _dept_of(pg, value):
    """A form without a department field (Philanthropy) counts under its unit's only department."""
    if value or pg.cfg.get("subunit"):
        return value or ""
    only = _departments(pg.cfg)
    return only[0] if len(only) == 1 else ""


def _fy_months(programs, td):
    """
    Registrations per month, per unit, for the financial year (April - March)
    that the period's last day falls in: 1 April up to that day.
    """
    start = getdate(f"{td.year if td.month >= 4 else td.year - 1}-04-01")
    months = {}
    for pg in _progs(_parse_filters(programs=programs, from_date=str(start), to_date=str(td))):
        w, p = pg.where()
        months[pg.key] = {m: cint(n) for m, n in frappe.db.sql(
            f"SELECT DATE_FORMAT({pg.adate}, '%%Y-%%m') AS m, COUNT(*) FROM ({pg.reg_sql}) r WHERE {w} GROUP BY m", p) if m}
    return {"from_date": str(start), "to_date": str(td), "label": f"{start.year}-{str(start.year + 1)[2:]}", "months": months}


def _unit_block(pg, jobs, ages, trend, srcs, depts):
    """Registrations of one unit in the period: total, where they are now, per day, per job and per age group."""
    cfg = pg.cfg
    w, p = pg.where()
    row = {"program": pg.key, "unit": cfg["unit_label"], "reg": 0, **{k: 0 for k in TALLY_KEYS}}
    for r in frappe.db.sql(
            f"SELECT IFNULL({pg.st}, '') AS st, COUNT(*) AS n FROM ({pg.reg_sql}) r WHERE {w} GROUP BY st",
            p, as_dict=True):
        n = cint(r.n)
        row["reg"] += n
        row[_tally(r.st)] += n

    trend[pg.key] = {str(d): cint(n) for d, n in frappe.db.sql(
        f"SELECT {pg.adate} AS d, COUNT(*) FROM ({pg.reg_sql}) r WHERE {w} GROUP BY d", p)}

    offer_st = tuple(STATUS["reach_offer"].get(pg.key) or ["-"])
    jc = _col("r", cfg["job_code"], pg.reg_fields)
    for role, code, n, offers in frappe.db.sql(
            f"""SELECT IFNULL(TRIM({pg.rl}), ''), IFNULL(TRIM({jc}), ''), COUNT(*),
                    SUM(IFNULL({pg.st}, '') IN %(_ins_off)s)
                FROM ({pg.reg_sql}) r WHERE {w} GROUP BY 1, 2 ORDER BY 3 DESC""",
            dict(p, _ins_off=offer_st)):
        jobs.append({"program": pg.key, "unit": cfg["unit_label"], "role": role, "job_code": code,
                     "n": cint(n), "offers": cint(offers)})

    band = pg.dim_expr("age_band")
    if band is None:
        ages.append({"program": pg.key, "band": None, "n": row["reg"]})   # the form has no age / date of birth
    else:
        for b, n in frappe.db.sql(
                f"SELECT {band} AS agb, COUNT(*) FROM ({pg.reg_sql}) r WHERE {w} GROUP BY agb", p):
            ages.append({"program": pg.key, "band": b or "", "n": cint(n)})

    # registrations per source and per department (the Offer Stage cards list every option)
    by_src, by_dept = {}, {}
    for s, dp, n in frappe.db.sql(
            f"SELECT {_src_expr(pg)}, {_dept_expr(pg)}, COUNT(*) FROM ({pg.reg_sql}) r WHERE {w} GROUP BY 1, 2", p):
        by_src[s or ""] = by_src.get(s or "", 0) + cint(n)
        dp = _dept_of(pg, dp)
        by_dept[dp] = by_dept.get(dp, 0) + cint(n)
    srcs += [{"program": pg.key, "value": k, "n": n} for k, n in by_src.items()]
    depts += [{"program": pg.key, "value": k, "n": n} for k, n in by_dept.items()]
    return row


def _offer_block(pg, fd, td):
    """
    Offers made in the period for one unit (offer day = first change into an
    offer status), each with where it stands now, gender, source, posting
    location and its dates; plus that unit's time-to-hire figures.
    """
    cfg, key = pg.cfg, pg.key
    tth = {"program": key, "unit": cfg["unit_label"], "new_to_offer": _stats([]), "interview_to_offer": _stats([]),
           "offer_to_it": _stats([]), "offer_to_decision": _stats([])}
    offer_all = STATUS["reach_offer"].get(key) or []
    if not offer_all:
        return [], tth
    group_of = {}
    for gkey, _label, groups in OFFER_GROUPS:
        for s in groups.get(key) or []:
            group_of.setdefault(_status_key(s), gkey)
    offer_set = {_status_key(s) for s in offer_all}
    awaiting = {_status_key(s) for s in dict(((g[0], g[2]) for g in OFFER_GROUPS))["awaiting"].get(key) or []}
    decided = offer_set - awaiting
    it_set = {_status_key(s) for s in STATUS.get("it_sent", {}).get(key) or []}

    w, p = pg.where()
    p["_ins_off"] = tuple(offer_all)
    gender = pg.dim_expr("gender") or "NULL"
    loc, title = (_col("r", cfg.get(k), pg.reg_fields) for k in ("location", "title"))
    mod = _col("r", "modified", pg.reg_fields)
    recs = frappe.db.sql(
        f"""SELECT r.name, IFNULL({pg.st}, '') AS st, {pg.adate} AS ad, {gender} AS g,
                {_src_expr(pg)} AS src, {_dept_expr(pg)} AS dept, IFNULL(TRIM({loc}), '') AS loc,
                IFNULL(NULLIF(TRIM({title}), ''), r.name) AS nm, IFNULL(TRIM({pg.rl}), '') AS role,
                DATE({mod if mod != 'NULL' else 'r.creation'}) AS md
            FROM ({pg.reg_sql}) r WHERE {w} AND IFNULL({pg.st}, '') IN %(_ins_off)s""", p, as_dict=True)
    if not recs:
        return [], tth
    names = [r.name for r in recs]
    hist = _changes(pg, names)
    letters = _letters(pg, names)

    # first interview (not cancelled) of each offered applicant
    first_iv = {}
    iv_sql, iv_f = pg.interview_sql()
    if iv_sql:
        canc = _col("i", "is_cancelled", iv_f)
        for i in range(0, len(names), 1000):
            for app, d in frappe.db.sql(
                    f"""SELECT i.application_id, MIN(i.interview_date) FROM ({iv_sql}) i
                        WHERE i.application_id IN %(names)s AND IFNULL({canc}, 0) = 0 AND i.interview_date IS NOT NULL
                        GROUP BY i.application_id""", {"names": tuple(names[i:i + 1000])}):
                first_iv[app] = getdate(d)

    out, v = [], {"new_to_offer": [], "interview_to_offer": [], "offer_to_it": [], "offer_to_decision": []}
    for r in recs:
        evs = hist.get(r.name) or []
        lt = letters.get(r.name) or {}
        offered_on = first_status = None
        decided_on = it_on = None
        for when, _frm, to in evs:
            k = _status_key(to)
            if offered_on is None and k in offer_set:
                offered_on, first_status = when, k
            if offered_on and decided_on is None and k in decided and when >= offered_on and first_status in awaiting:
                decided_on = when
            if it_on is None and k in it_set:
                it_on = when
        est = False
        if offered_on is None:
            # No recorded change into an offer status: the offer letter / document collection date,
            # else the day the record was last updated (only that one is an estimate).
            if lt.get("sent"):
                offered_on = getdate(lt["sent"])
            else:
                offered_on, est = (getdate(r.md) if r.md else None), True
        if not offered_on or not (fd <= offered_on <= td):
            continue
        cycle = _days(offered_on, decided_on) if decided_on else None
        if cycle is None and lt.get("sent") and lt.get("decided"):
            cycle = _days(lt["sent"], lt["decided"])
        to_offer = _days(r.ad, offered_on)
        iv = first_iv.get(r.name)
        iv_offer = _days(iv, offered_on) if iv and iv <= offered_on else None
        to_it = _days(offered_on, it_on) if it_on and it_on >= offered_on else None
        v["new_to_offer"].append(to_offer)
        v["interview_to_offer"].append(iv_offer)
        v["offer_to_it"].append(to_it)
        v["offer_to_decision"].append(cycle)
        g = r.g if r.g is not None else None
        out.append({
            "program": key, "id": r.name, "name": r.nm, "role": r.role, "status": r.st,
            "group": group_of.get(_status_key(r.st), "accepted"),
            "offered_on": str(offered_on), "est": est,
            "gender": (g or "Not given") if g is not None else None,
            "source": r.src or "Not given",
            "dept": _dept_of(pg, r.dept) or "Not given",
            "location": _place(lt.get("loc") or r.loc) or "Not given",
            "state": _state_of(lt.get("loc") or r.loc) or "Not given",
            "loc_from": "letter" if lt.get("loc") else ("registration" if r.loc else ""),
            "to_offer": to_offer, "iv_to_offer": iv_offer, "to_it": to_it, "cycle": cycle,
        })
    for k, vals in v.items():
        tth[k] = _stats(vals)
    tth["estimated"] = sum(1 for o in out if o["est"])
    return out, tth


def _recruiters(progs, fd, td):
    """
    Recruiter performance from the Application Status changes made in the
    period (who changed it = the recruiter who handled that applicant).
    Days to act = days since the applicant's previous status change (or the
    application date, for the first change).
    """
    rows = {}
    since, until = f"{fd} 00:00:00", f"{add_days(td, 1)} 00:00:00"
    for pg in progs:
        field = pg.cfg["status"]
        rx = _status_rx(field)
        w, p = pg.where()
        offer_set = {_status_key(s) for s in STATUS["reach_offer"].get(pg.key) or []}
        joined_set = {_status_key(s) for s in STATUS["reach_joined"].get(pg.key) or []}
        ver = frappe.db.sql(
            f"""SELECT v.docname, v.creation, v.owner, {pg.adate} AS ad, {_version_slice(field)} AS data
                FROM `tabVersion` v JOIN ({pg.reg_sql}) r ON r.name = v.docname
                WHERE v.ref_doctype = %(_ins_dt)s AND v.data LIKE %(_ins_like)s
                    AND v.creation >= %(_ins_from)s AND v.creation < %(_ins_to)s AND {w}
                ORDER BY v.creation""",
            dict(p, _ins_dt=pg.cfg["reg"], _ins_like=f'%"{field}"%', _ins_from=since, _ins_to=until), as_dict=True)
        if not ver:
            continue
        # each applicant's last status change before the period (start point for "days to act")
        docs = sorted({x.docname for x in ver})
        prev = {}
        for i in range(0, len(docs), 1000):
            for d, c in frappe.db.sql(
                    """SELECT docname, MAX(creation) FROM `tabVersion`
                       WHERE ref_doctype = %(dt)s AND docname IN %(names)s AND data LIKE %(like)s AND creation < %(since)s
                       GROUP BY docname""",
                    {"dt": pg.cfg["reg"], "names": tuple(docs[i:i + 1000]), "like": f'%"{field}"%', "since": since}):
                prev[d] = getdate(c)
        for x in ver:
            ch = _parse_change(rx, x.data)
            if not ch:
                continue
            frm, to = ch
            when = getdate(x.creation)
            start = prev.get(x.docname) or (getdate(x.ad) if x.ad else None)
            prev[x.docname] = when
            if x.owner in SYSTEM_USERS:
                continue
            row = rows.setdefault(x.owner, {"user": x.owner, "units": {}, "handled": set(), "forward": set(),
                                            "rejected": set(), "hold": set(), "offers": set(), "joined": set(),
                                            "changes": 0, "days": [], "to": {}})
            doc = (pg.key, x.docname)
            row["changes"] += 1
            row["handled"].add(doc)
            row["units"][pg.cfg["unit_label"]] = row["units"].get(pg.cfg["unit_label"], 0) + 1
            stage = _stage(to)
            if stage == "Not selected":
                row["rejected"].add(doc)
            elif stage == "On hold":
                row["hold"].add(doc)
            elif stage != "New":
                row["forward"].add(doc)
            if _status_key(to) in offer_set and _status_key(frm) not in offer_set:
                row["offers"].add(doc)
            if _status_key(to) in joined_set and _status_key(frm) not in joined_set:
                row["joined"].add(doc)
            row["to"][to] = row["to"].get(to, 0) + 1
            if start:
                row["days"].append(_days(start, when))

    if not rows:
        return []
    users = {u.name: u for u in frappe.get_all("User", filters={"name": ["in", list(rows)]},
                                               fields=["name", "full_name", "user_type"])}
    names = _full_names(list(rows))
    out = []
    for user, row in rows.items():
        u = users.get(user)
        if u and u.user_type == "Website User":
            continue       # applicants / portal users editing their own form are not recruiters
        handled = len(row["handled"])
        st = _stats(row["days"])
        out.append({
            "user": user, "name": names.get(user) or (u.full_name if u else "") or _person(user, names),
            "units": sorted(row["units"], key=lambda k: -row["units"][k]),
            "handled": handled, "forward": len(row["forward"]), "rejected": len(row["rejected"]),
            "hold": len(row["hold"]), "offers": len(row["offers"]), "joined": len(row["joined"]),
            "changes": row["changes"],
            # conversion = offers released ÷ candidates handled; forward_rate = moved forward ÷ handled
            "conversion": round(100.0 * len(row["offers"]) / handled, 1) if handled else 0,
            "forward_rate": round(100.0 * len(row["forward"]) / handled, 1) if handled else 0,
            "median_days": st["median"], "avg_days": st["avg"],
            "to": sorted(([k or "(blank)", n] for k, n in row["to"].items()), key=lambda x: -x[1])[:12],
        })
    out.sort(key=lambda x: (-x["handled"], x["name"]))
    return out


# ── Excel export ───────────────────────────────────────────────────────────

def _cell_safe(v):
    """Applicant-typed text (names, sources, locations) must never run as an Excel formula."""
    if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + v
    return v


@frappe.whitelist()
def download_insights_xlsx(from_date=None, to_date=None, unit=None, all_time=0):
    """Every number behind the Recruitment Analytics tab, one sheet per block (same filters and scope)."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    d = get_insights(from_date, to_date, unit, all_time=all_time)
    label = {c["key"]: c["unit_label"] for c in PROGRAMS}
    units = d["units"]
    head_font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    head_fill = PatternFill("solid", fgColor="1A3550")
    wb = Workbook()
    wb.remove(wb.active)

    def sheet(title, about, header, rows):
        ws = wb.create_sheet(title[:31])
        ws.append([title])
        ws["A1"].font = Font(name="Calibri", size=13, bold=True, color="1A3550")
        ws.append([about])
        ws["A2"].font = Font(name="Calibri", size=9, italic=True, color="595959")
        ws.append([])
        ws.append(header)
        for c in range(1, len(header) + 1):
            cell = ws.cell(row=4, column=c)
            cell.font, cell.fill = head_font, head_fill
            cell.alignment = Alignment(wrap_text=True, vertical="center")
        for r in rows:
            ws.append(["" if v is None else _cell_safe(v) for v in r])
        for c, h in enumerate(header, 1):
            width = max([len(str(h))] + [len(str(r[c - 1])) for r in rows if c - 1 < len(r) and r[c - 1] is not None])
            ws.column_dimensions[get_column_letter(c)].width = min(48, max(10, width + 2))
        ws.freeze_panes = "A5"
        return ws

    scope = "All units" if not d["unit"] else label.get(d["unit"], d["unit"])
    period = f'{d["from_date"]} to {d["to_date"]} ({d["days"]} days)'
    total = sum(u["reg"] for u in units)
    offers = d["offers"]
    by_group = {k: sum(1 for o in offers if o["group"] == k) for k, _ in OFFER_STATUS}
    sheet("Summary", f"Pathways Recruitment Analytics · {scope} · {period} · generated {d['generated_at'][:16]}",
          ["Measure", "Value", "How it is counted"], [
              ["Registrations", total, "Application date in the period"],
              ["Average per unit", round(total / len(units), 1) if units else 0, "Registrations ÷ units shown"],
              ["Average per day", round(total / d["days"], 1), "Registrations ÷ days in the period"],
              ["Offers made", len(offers), "First change into an offer status in the period"],
              *[[f"Offers – {lbl}", by_group[k], "Where the offer stands now"] for k, lbl in OFFER_STATUS],
              ["Recruiters active", len(d["recruiters"]), "People who changed an Application Status in the period"],
          ])
    sheet("Units", "Registrations per unit (application date in the period) and where they are now",
          ["Unit", "Registrations", "% of all", "New", "Select", "In Process", "Offer Process", "Joined", "Reject"],
          [[u["unit"], u["reg"], round(100.0 * u["reg"] / total, 1) if total else 0, u["new"], u["select"],
            u["process"], u["offer"], u["joined"], u["reject"]] for u in units])
    days = sorted({day for t in d["trend"].values() for day in t})
    sheet("Registrations by day", "Registrations per day and unit",
          ["Date"] + [u["unit"] for u in units] + ["Total"],
          [[day] + [d["trend"].get(u["program"], {}).get(day, 0) for u in units]
           + [sum(d["trend"].get(u["program"], {}).get(day, 0) for u in units)] for day in days])
    sheet("Jobs", "Applications per job (role + job code) in each unit",
          ["Unit", "Role", "Job code", "Applications", "Reached offer"],
          [[label.get(j["program"]), j["role"] or "(no role)", j["job_code"], j["n"], j["offers"]]
           for j in sorted(d["jobs"], key=lambda j: (label.get(j["program"]), -j["n"]))])
    sheet("Age groups", "Age at application (age field, else date of birth); blank = not given",
          ["Unit", "Age group", "Applicants"],
          [[label.get(a["program"]), "Not captured on this form" if a["band"] is None else (a["band"] or "Not given"),
            a["n"]] for a in d["ages"]])
    metrics = [("new_to_offer", "New applicant → offer"), ("interview_to_offer", "Interview → offer"),
               ("offer_to_it", "Offer → IT team onboarding"), ("offer_to_decision", "Offer → candidate decision")]
    sheet("Time to hire", "Days, for offers made in the period (median / average / number of applicants)",
          ["Unit"] + [f"{m} – {x}" for _, m in metrics for x in ("median", "average", "n")],
          [[t["unit"]] + [t[k][x] for k, _ in metrics for x in ("median", "avg", "n")] for t in d["time_to_hire"]])
    sheet("Recruiters", "Application Status changes made in the period, per person",
          ["Recruiter", "Email", "Units", "Candidates handled", "Moved forward", "Rejected", "On hold",
           "Offers released", "Joined", "Status changes", "Conversion % (offers ÷ handled)",
           "Moved forward %", "Median days to act", "Average days to act"],
          [[r["name"], r["user"], ", ".join(r["units"]), r["handled"], r["forward"], r["rejected"], r["hold"],
            r["offers"], r["joined"], r["changes"], r["conversion"], r["forward_rate"], r["median_days"],
            r["avg_days"]] for r in d["recruiters"]])
    for title, opts, regs, field, what in (
            ("Sources", d.get("source_options") or {}, d.get("reg_sources") or [], "source",
             "Every source on each unit's registration form: applicants (application date in the period) and offers made"),
            ("Departments", d.get("departments") or {}, d.get("reg_departments") or [], "dept",
             "Every department of each unit: applicants (application date in the period) and offers made")):
        rows = {}
        for prog, values in opts.items():
            for v in values:
                rows.setdefault((prog, v.lower()), [label.get(prog), v, 0, 0])
        for r in regs:
            v = r["value"] or "Not given"
            rows.setdefault((r["program"], v.lower()), [label.get(r["program"]), v, 0, 0])[2] += r["n"]
        for o in offers:
            v = o[field] or "Not given"
            rows.setdefault((o["program"], v.lower()), [label.get(o["program"]), v, 0, 0])[3] += 1
        sheet(title, what, ["Unit", title[:-1], "Applicants", "Offers made"],
              sorted(rows.values(), key=lambda r: (r[0] or "", -r[3], -r[2], r[1])))
    sheet("Offers", "Every offer made in the period (offer day = first change into an offer status)",
          ["Unit", "Applicant ID", "Name", "Role", "Status now", "Offer status", "Offer day", "Offer day estimated",
           "Gender", "Source", "Department", "Posting location", "State", "Location from", "Days application → offer",
           "Offer cycle days"],
          [[label.get(o["program"]), o["id"], o["name"], o["role"], o["status"], dict(OFFER_STATUS).get(o["group"]),
            o["offered_on"], "Yes" if o["est"] else "", o["gender"] or "Not captured", o["source"], o["dept"], o["location"],
            o["state"], o["loc_from"], o["to_offer"], o["cycle"]] for o in offers])

    buf = BytesIO()
    wb.save(buf)
    frappe.response["filename"] = f"Recruitment Analytics {d['from_date']} to {d['to_date']}.xlsx"
    frappe.response["filecontent"] = buf.getvalue()
    frappe.response["type"] = "binary"
