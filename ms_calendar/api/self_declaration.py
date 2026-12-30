"""Self Declaration PDF: one "Self Declaration Attach" field per unit, sent to
the panel with the FINAL ROUND interview invite only.

1. The candidate submits the common web form /foundation-self-declaration
   (DocType "Foundation Self Declaration Form"). on_self_declaration_saved
   (doc_events in hooks.py) queues make_self_declaration_pdf, which prints the
   form and stores the PDF on the applicant's registration form, in that
   unit's "Self Declaration Attach" field (TARGET_FIELD).

   * Field keeps its own flow: the cloud Server Script "Field Self
     Declaration Pdf" fills Field Registration Form.self_declaration from the
     "Field Self Declaration" form (every Field applicant already has it).
   * Enablers / Finance Fellowship: while the cloud Server Script
     "Enablers - Self Declaration PDF" is enabled it does this job, so it is
     skipped here (no second copy). Disable that script and this code takes
     over, filling the same fields.

2. Interview invites. is_final_round() says whether a schedule is the unit's
   last interview round; final_round_attachments() then returns the PDF to
   attach (made on the spot if it is missing). Each unit's create/reschedule
   code adds it:
     Field        ms_field._field_auto_attach_fields (Leader Round-1/2/3, Calibration)
     Philanthropy ms_philanthropy (Final Round)
     Health       ms_health (its last round: Round Three for Hospital and
                  Urban, Round Two for PG / MBBS Fellowship)
     Scholarship  msgraph Interview Schedule (Round Two)
     Enablers     ms_enablers._invite_attachments (Final Round)
"""

import frappe

SD_DOCTYPE = "Foundation Self Declaration Form"

FRF = "Field Registration Form"
PHIL = "Phil Registration Form"
HEALTH = "Health Registration Form"
SCHOLARSHIP = "Scholarship Recruitment Form"
ERF = "Enablers Registration Form"

NEW_FIELD = "self_declaration_attach"
LABEL = "Self Declaration Attach"

# Registration form → its "Self Declaration Attach" field. Field and Enablers
# already had one (filled by their cloud Server Scripts); the other three get
# the new field from ensure_self_declaration_fields (after_migrate).
TARGET_FIELD = {
    FRF: "self_declaration",
    PHIL: NEW_FIELD,
    HEALTH: NEW_FIELD,
    SCHOLARSHIP: NEW_FIELD,
    ERF: "en_self_declaration_pdf",
}

# Units whose PDF is made by a cloud Server Script instead of this file.
# Field always; Enablers only while its script is enabled.
ENABLERS_SCRIPT = "Enablers - Self Declaration PDF"

# Same order the cloud "Self Declaration Unit Autoset" script uses to find
# the applicant, for records saved without source_form.
SOURCE_FORMS = (FRF, PHIL, HEALTH, SCHOLARSHIP, ERF)


# ── 1. PDF on submit ─────────────────────────────────────────────────────────


def on_self_declaration_saved(doc, method=None):
    """doc_events on_update of Foundation Self Declaration Form. The print
    runs in the background, after the candidate's save has committed, so a
    slow or failed PDF never holds up or breaks the submission."""
    if not doc.get("applicant_id"):
        return
    frappe.enqueue(
        "ms_calendar.api.self_declaration.make_self_declaration_pdf",
        queue="short",
        enqueue_after_commit=True,
        now=bool(frappe.flags.in_test),
        job_id=f"self_declaration_pdf::{doc.name}",
        deduplicate=True,
        sd_name=doc.name,
    )


def make_self_declaration_pdf(sd_name):
    """Print one Foundation Self Declaration Form and put the PDF on its
    applicant's registration form. Returns the file url, or None."""
    if not frappe.db.exists(SD_DOCTYPE, sd_name):
        return None
    sd = frappe.get_doc(SD_DOCTYPE, sd_name)
    source = _source_form(sd)
    if not source or _handled_by_server_script(source):
        return None
    try:
        return _print_to_registration(sd, source)
    except Exception:
        frappe.log_error(
            title=f"Self Declaration PDF failed: {sd_name}",
            message=f"{sd_name} ({sd.applicant_id}, {source})\n\n{frappe.get_traceback()}"[:4000],
        )
        return None


def _source_form(sd):
    source = sd.get("source_form")
    if source in TARGET_FIELD and frappe.db.exists(source, sd.applicant_id):
        return source
    for dt in SOURCE_FORMS:
        if frappe.db.exists("DocType", dt) and frappe.db.exists(dt, sd.applicant_id):
            return dt
    return None


def _handled_by_server_script(source):
    if source == FRF:
        return True
    if source == ERF:
        return frappe.db.get_value("Server Script", ENABLERS_SCRIPT, "disabled") == 0
    return False


def _print_to_registration(sd, source):
    field = TARGET_FIELD[source]
    if not frappe.get_meta(source).has_field(field):
        frappe.log_error(
            title=f"Self Declaration PDF: no {field} on {source}",
            message=f"Run ms_calendar.api.self_declaration.ensure_self_declaration_fields ({sd.name}).",
        )
        return None

    # Candidates submit as Guest, who has no print permission; the print
    # itself is ours, not theirs.
    prev = frappe.flags.ignore_print_permissions
    frappe.flags.ignore_print_permissions = True
    try:
        pdf = frappe.get_print(SD_DOCTYPE, sd.name, print_format=_print_format(), as_pdf=True)
    finally:
        frappe.flags.ignore_print_permissions = prev
    if not pdf:
        return None

    applicant_id = sd.applicant_id
    # One file per applicant: a re-submitted declaration replaces the old PDF.
    fname = f"{applicant_id}_self_declaration.pdf"
    for old in frappe.get_all(
        "File",
        filters={"attached_to_doctype": source, "attached_to_name": applicant_id, "file_name": fname},
        pluck="name",
    ):
        frappe.delete_doc("File", old, ignore_permissions=True, force=True)

    f = frappe.get_doc(
        {
            "doctype": "File",
            "file_name": fname,
            "content": pdf,
            # Health / personal details — never a public file.
            "is_private": 1,
            "attached_to_doctype": source,
            "attached_to_name": applicant_id,
            "attached_to_field": field,
        }
    ).insert(ignore_permissions=True)

    values = {field: f.file_url}
    # Enablers' invite code also reads the Medical Fitness Form; fill it when
    # empty or when it only held an earlier self-declaration PDF (same rule
    # as the cloud Enablers script).
    if source == ERF and frappe.get_meta(ERF).has_field("medical_fitness_form"):
        current = frappe.db.get_value(ERF, applicant_id, ["medical_fitness_form", field], as_dict=True)
        mff = current.get("medical_fitness_form") or ""
        if not mff or mff == current.get(field) or "self_declaration" in mff:
            values["medical_fitness_form"] = f.file_url
    frappe.db.set_value(source, applicant_id, values, update_modified=False)
    return f.file_url


def _print_format():
    custom = frappe.db.get_value(
        "Property Setter",
        {"doc_type": SD_DOCTYPE, "property": "default_print_format"},
        "value",
    )
    if custom and frappe.db.exists("Print Format", {"name": custom, "disabled": 0}):
        return custom
    return "Standard"


# ── 2. Final Round invite ────────────────────────────────────────────────────


def is_final_round(doctype, interview_round, role=None):
    """True when this interview is the unit's last round."""
    r = str(interview_round or "").strip().lower()
    if not r:
        return False
    if doctype == FRF:
        # Leader rounds (all use the "Leader Final Round" feedback form) and
        # the Calibration Process after them.
        return "leader round" in r or "calibration" in r
    if doctype in (PHIL, ERF):
        return r.startswith("final round")
    if doctype == SCHOLARSHIP:
        return r.startswith("round two") or r.startswith("round 2")
    if doctype == HEALTH:
        return _health_is_final(interview_round, role)
    return False


def _health_is_final(interview_round, role=None):
    """Health's round comes from application_status (Shortlist - R1 → Round
    Two, …) and its last round depends on the sub-unit: Round Three for
    Hospital and Urban, Round Two for PG / MBBS Fellowship."""
    from ms_calendar.api.ms_health import (
        FEEDBACK_FORM_URLS,
        ROUND_ALIASES,
        _resolve_sub_unit,
    )

    order = {"Round One": 1, "Round Two": 2, "Round Three": 3}
    status = str(interview_round or "").strip()
    if status == "Shortlist - R3":
        return True  # already past Round Three
    reached = order.get(ROUND_ALIASES.get(status, status), 0)
    last = max(order.get(k, 0) for k in FEEDBACK_FORM_URLS[_resolve_sub_unit(role)])
    return bool(reached) and reached >= last


def attach_url(doctype, applicant_id, generate=True):
    """The applicant's Self Declaration Attach url. If the field is empty
    but the candidate did submit the form, the PDF is made now."""
    field = TARGET_FIELD.get(doctype)
    if not field or not applicant_id or not frappe.db.exists(doctype, applicant_id):
        return None
    if not frappe.get_meta(doctype).has_field(field):
        return None
    url = frappe.db.get_value(doctype, applicant_id, field)
    if url or not generate:
        return url or None
    if doctype == FRF:
        # Field's own regeneration (Field Self Declaration → self_declaration).
        from ms_calendar.api.ms_field import _ensure_frf_attachment

        _ensure_frf_attachment(applicant_id, field)
        return frappe.db.get_value(doctype, applicant_id, field) or None
    latest = frappe.get_all(
        SD_DOCTYPE,
        filters={"applicant_id": applicant_id},
        pluck="name",
        order_by="creation desc",
        limit=1,
    )
    if not latest:
        return None
    try:
        return _print_to_registration(frappe.get_doc(SD_DOCTYPE, latest[0]), doctype)
    except Exception:
        frappe.log_error(
            title=f"Self Declaration PDF failed: {latest[0]}",
            message=f"Invite fallback for {applicant_id}\n\n{frappe.get_traceback()}"[:4000],
        )
        return None


def final_round_attachments(doctype, applicant_id, interview_round, role=None):
    """[url] of the Self Declaration PDF for a final-round invite, else []."""
    if not is_final_round(doctype, interview_round, role):
        return []
    url = attach_url(doctype, applicant_id)
    return [url] if url else []


def add_to_attachment_paths(attachment_paths, extra_urls):
    """Merge urls into the JSON list string the form JS sends as
    attachment_paths (for units whose attach helper has no extra_paths)."""
    if not extra_urls:
        return attachment_paths
    try:
        paths = frappe.parse_json(attachment_paths) if attachment_paths else []
    except Exception:
        paths = []
    if not isinstance(paths, list):
        paths = []
    for url in extra_urls:
        if url and url not in paths:
            paths.append(url)
    return frappe.as_json(paths)


# ── Schema + backfill ────────────────────────────────────────────────────────


def ensure_self_declaration_fields():
    """after_migrate, idempotent: the "Self Declaration Attach" field on the
    Phil, Health and Scholarship registration forms (placed after Medical
    Fitness Form), and the same label on Field's and Enablers' existing
    fields. Never breaks a migrate."""
    for doctype, field in TARGET_FIELD.items():
        if not frappe.db.exists("DocType", doctype):
            continue
        try:
            if field == NEW_FIELD:
                _add_attach_field(doctype)
            else:
                _relabel(doctype, field)
        except Exception:
            frappe.log_error(
                title=f"Self Declaration Attach field: {doctype}",
                message=frappe.get_traceback()[:4000],
            )


def _add_attach_field(doctype):
    if frappe.get_meta(doctype).has_field(NEW_FIELD):
        return
    spec = {
        "fieldname": NEW_FIELD,
        "label": LABEL,
        "fieldtype": "Attach",
        "description": "PDF of the candidate's Self Declaration form, made when they submit it. "
        "Sent to the panel with the Final Round invite.",
    }
    if not frappe.db.get_value("DocType", doctype, "custom"):
        from frappe.custom.doctype.custom_field.custom_field import create_custom_field

        create_custom_field(doctype, dict(spec, insert_after="medical_fitness_form"))
        return

    dt = frappe.get_doc("DocType", doctype)
    row = dt.append("fields", spec)
    after = next((i for i, f in enumerate(dt.fields) if f.fieldname == "medical_fitness_form"), None)
    if after is not None:
        dt.fields.remove(row)
        dt.fields.insert(after + 1, row)
        for i, f in enumerate(dt.fields, start=1):
            f.idx = i
    dt.flags.ignore_permissions = True
    dt.save()
    frappe.db.commit()


def _relabel(doctype, field):
    name = frappe.db.get_value(
        "DocField", {"parent": doctype, "parenttype": "DocType", "fieldname": field}, "name"
    )
    if not name or frappe.db.get_value("DocField", name, "label") == LABEL:
        return
    frappe.db.set_value("DocField", name, "label", LABEL, update_modified=False)
    frappe.clear_cache(doctype=doctype)
    frappe.db.commit()


@frappe.whitelist(methods=["POST"])
def backfill_self_declaration_pdfs(unit_form=None, only_missing=1):
    """Make the PDF for declarations submitted before this existed.
    System Manager only. unit_form = one registration DocType, or all."""
    frappe.only_for("System Manager")
    only_missing = frappe.utils.cint(only_missing)
    done, skipped, seen = [], 0, set()
    # Newest first: an applicant who submitted twice gets their latest one.
    for sd in frappe.get_all(
        SD_DOCTYPE,
        filters={"applicant_id": ["is", "set"]},
        fields=["name", "applicant_id", "source_form"],
        order_by="creation desc",
    ):
        if sd.applicant_id in seen:
            skipped += 1
            continue
        seen.add(sd.applicant_id)
        source = _source_form(sd)
        if not source or (unit_form and source != unit_form) or _handled_by_server_script(source):
            skipped += 1
            continue
        if only_missing and frappe.db.get_value(source, sd.applicant_id, TARGET_FIELD[source]):
            skipped += 1
            continue
        url = make_self_declaration_pdf(sd.name)
        if url:
            done.append(f"{sd.applicant_id} ← {sd.name}")
            frappe.db.commit()
    return {"made": len(done), "skipped": skipped, "records": done}
