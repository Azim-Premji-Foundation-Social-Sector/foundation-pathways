"""University recruitment (Azim Premji University) — the whole flow, from JD
approval to onboarding hand-over, for teaching and non-teaching roles.

Source: "Process Doc Part 1 – Teaching roles", "Process Document Part 2 –
Non-teaching", "University – Structure", the Application Form, the
Information Summary Sheet and the Consolidated feedback sheet (2026-12-06).

Every stage of a candidate lives on "University Registration Form":
    current_stage       the round the candidate is in now (flow depends on the job)
    application_status  In Process / On Hold / Rejected / Selected / Offer … / Joined
    stage_log           one row per decision (who, when, outcome, remarks)

Emails: every email goes through `send()`, which takes the sender and the
"Only send to" address from University Settings — while that is filled, no
email can reach anyone else.
"""

import frappe
from frappe import _
from frappe.core.doctype.file.utils import attach_files_to_document
from frappe.utils import (
	add_days,
	add_months,
	add_years,
	cint,
	escape_html,
	get_url,
	get_url_to_form,
	getdate,
	now_datetime,
	nowdate,
)

APP = "University Registration Form"
JOB = "Job Opening"  # University JDs are Job Openings with unit = UNIT
UNIT = "Azim Premji University"
SCHEDULE = "University Interview Schedule"
FEEDBACK = "University Feedback"
FITMENT = "University Fitment"
DOCS = "University Document Collection"
ISS = "University Information Summary"
SETTINGS = "University Settings"
RECRUITER_ROLE = "University Recruiter"

APPLICATION_ROUTE = "/university-application/new"
FEEDBACK_ROUTE = "/university-interview-feedback/new"
ISS_ROUTE = "/university-information-summary/new"
UPLOAD_ROUTE = "/university-document-upload/new"
RECOMMENDATION_ROUTE = "/university-recommendation-upload/new"
PRESENTATION_ROUTE = "/university-presentation-upload/new"

# ---------------------------------------------------------------- the flows
HR_REVIEW = "HR CV Review"
FUNCTIONAL_REVIEW = "Functional CV Review"
PANEL = "Panel Presentation"
GUIDELINE_SCHOOL = "SOD"  # the panel presentation round has guideline documents only for this school
LEADER = "University Leader Round"
HEAD_TEACHING = "Head of University Round"
HEAD_NON_TEACHING = "Head of University / CPO Round"

# Reviews happen on the desk; every other stage is an interview / test round.
REVIEW_STAGES = (HR_REVIEW, FUNCTIONAL_REVIEW)
INTERVIEW_STAGES = (
	"Exploratory Round",
	"Recruiter Round",
	"Assignment Round",
	PANEL,
	"Associate Director Round",
	"Function Leader Round",
	"Demo Class / Workshop",
	"Written Test",
	"Director Round",
	LEADER,
	HEAD_TEACHING,
	HEAD_NON_TEACHING,
)
OFFER_DOCS = "Offer - Documents Requested"
OFFER_FITMENT = "Offer - Fitment with C&B"
OFFER_RELEASED = "Offer Released"
OFFER_ACCEPTED = "Offer Accepted"
ONBOARDING = "Handed to Onboarding"
OFFER_STAGES = (OFFER_DOCS, OFFER_FITMENT, OFFER_RELEASED, OFFER_ACCEPTED, ONBOARDING)
ALL_STAGES = REVIEW_STAGES + INTERVIEW_STAGES + OFFER_STAGES
# Per-round outcomes set by hand on Application status: "<Round> - Selected" / "<Round> - Rejected".
ROUND_SELECTED = tuple(f"{s} - Selected" for s in REVIEW_STAGES + INTERVIEW_STAGES)
ROUND_REJECTED = tuple(f"{s} - Rejected" for s in REVIEW_STAGES + INTERVIEW_STAGES)


def in_process(status):
	"""Application status is now the round the candidate is in ("In Process" only on older rows)."""
	return status in (STATUS_NEW, STATUS_IN_PROCESS) or status in ALL_STAGES or status in ROUND_SELECTED

STATUS_NEW = "New Applicant"  # set on submit; recruiter moves it to HR CV Review
STATUS_IN_PROCESS = "In Process"
STATUS_ON_HOLD = "On Hold"
STATUS_REJECTED = "Rejected"
STATUS_SELECTED = "Selected"
STATUS_OFFER_ACCEPTED = "Offer Accepted"
STATUS_OFFER_DECLINED = "Offer Declined"
STATUS_JOINED = "Joined"
CLOSED_STATUSES = (STATUS_REJECTED, STATUS_OFFER_DECLINED, STATUS_JOINED, "Withdrawn") + ROUND_REJECTED
REJECTED_STATUSES = (STATUS_REJECTED,) + ROUND_REJECTED

SENIOR_TEACHING = ("Professor",)  # always meet the Head of University
SENIOR_NON_TEACHING = ("Manager", "Director")  # meet Head of University + CPO

# Job Opening JD approval chain (teaching JDs also go to Communications).
JD_DRAFT = "Draft"
JD_PF = "Pending PF Lead Review"
JD_COMMS = "Pending Communications Review"
JD_RL = "Pending Recruitment Lead Review"
JD_POSTED = "Posted"
JD_CLOSED = "Closed"


def flow_for(job):
	"""The ordered rounds for a job opening (a doc or a dict with the job's
	track / category / campus / programme / level / assignment flags)."""
	g = job.get if hasattr(job, "get") else job.__getitem__
	track = g("track")
	category = g("non_teaching_category")
	level = g("level") or ""
	if track == "Teaching":
		programme = g("programme")
		assignment = cint(g("assignment_required")) or g("university_school") == "URC"
		if programme == "UG":
			# UG process: Exploratory > Associate Director > Recruiter call > Panel (job talk, demo class,
			# research and teaching talk, UG faculty interactions) > Director > University Leader.
			stages = [HR_REVIEW, FUNCTIONAL_REVIEW, "Exploratory Round", "Associate Director Round", "Recruiter Round"]
			if assignment:
				stages.append("Assignment Round")
			stages += [PANEL, "Director Round", LEADER]
		elif programme == "PG":
			# PG process: Exploratory > Recruiter > Assignment (if required) > School Director > University Leader.
			stages = [HR_REVIEW, FUNCTIONAL_REVIEW, "Exploratory Round", "Recruiter Round"]
			if assignment:
				stages.append("Assignment Round")
			stages += ["Director Round", LEADER]
		else:
			stages = [HR_REVIEW, FUNCTIONAL_REVIEW, "Exploratory Round", "Recruiter Round"]
			if assignment:
				stages.append("Assignment Round")
			stages += [PANEL, "Associate Director Round", LEADER]
		if level in SENIOR_TEACHING or cint(g("extra_leadership_round")):
			stages.append(HEAD_TEACHING)
		return stages
	if category == "Academic Resource Centre (ARC)":
		return [HR_REVIEW, FUNCTIONAL_REVIEW, "Recruiter Round", "Exploratory Round", "Demo Class / Workshop", LEADER]
	if category == "Bridge Programme":
		return [HR_REVIEW, FUNCTIONAL_REVIEW, "Recruiter Round", "Written Test", "Exploratory Round", LEADER]
	if category == "Academic Associate":
		return [HR_REVIEW, FUNCTIONAL_REVIEW, "Exploratory Round", "Recruiter Round", "Director Round", LEADER]
	# General Operations (Admissions, Outreach, Placement, Student Affairs, PO, Lab …)
	stages = [HR_REVIEW, FUNCTIONAL_REVIEW, "Recruiter Round", "Exploratory Round", "Function Leader Round", LEADER]
	if level in SENIOR_NON_TEACHING or cint(g("extra_leadership_round")):
		stages.append(HEAD_NON_TEACHING)
	return stages


def needs_information_summary(job):
	"""Teaching, ARC and Academic Associate candidates fill the Information Summary Sheet."""
	return job.get("track") == "Teaching" or job.get("non_teaching_category") in (
		"Academic Resource Centre (ARC)",
		"Academic Associate",
	)


def needs_reference_check(job):
	"""One reference check for non-teaching (not AA / ARC — they give recommendation letters)."""
	return job.get("track") == "Non-Teaching" and not needs_information_summary(job)


def information_summary_stage(job):
	"""When the sheet is asked for: teaching after the panel presentation,
	AA / ARC before the University Leader round."""
	flow = flow_for(job)
	if job.get("track") == "Teaching" and PANEL in flow:
		return flow[flow.index(PANEL) + 1]
	return LEADER


def recruiter_must_call(flow, stage):
	"""From the panel round onwards the recruiter speaks to the candidate
	before the regret email (teaching: panel onwards; others: final rounds)."""
	if PANEL in flow:
		return flow.index(stage) >= flow.index(PANEL) if stage in flow else True
	return stage in (LEADER, HEAD_TEACHING, HEAD_NON_TEACHING, "Function Leader Round", "Director Round", "Demo Class / Workshop")


# ---------------------------------------------------------------- settings + email
def settings():
	return frappe.get_cached_doc(SETTINGS)


def setting_email(fieldname):
	"""An address from University Settings ("" when it is not filled)."""
	return (settings().get(fieldname) or "").strip()


def sender_email():
	"""University Settings sender, else the site's default outgoing account."""
	return setting_email("sender_email") or frappe.db.get_value("Email Account", {"default_outgoing": 1}, "email_id")


def consolidated_feedback_url(application):
	return get_url(f"/printview?doctype={APP}&name={application}&format=University Consolidated Feedback")


def send(recipients, subject, message, reference_doctype=None, reference_name=None, attachments=None, cc=None, sender=None):
	"""The only way this module sends email. While "Only send to" is set in
	University Settings every recipient (and cc) is replaced by that address."""
	s = settings()
	only = (s.get("only_send_to") or "").strip()
	recipients = [r for r in (recipients if isinstance(recipients, (list, tuple)) else [recipients]) if r]
	cc = [r for r in (cc or []) if r]
	if only:
		recipients, cc = [only], []
	if not recipients:
		return
	frappe.sendmail(
		recipients=sorted(set(recipients)),
		cc=sorted(set(cc) - set(recipients)),
		sender=(sender or "").strip() or sender_email(),
		subject=subject,
		message=wrap(message),
		reference_doctype=reference_doctype,
		reference_name=reference_name,
		attachments=attachments,
		now=cint(s.get("send_immediately")) == 1,
	)


def wrap(body):
	return (
		'<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937;line-height:1.55">'
		f"{body}"
		'<p style="margin-top:18px">Regards,<br>People Function<br>Azim Premji University</p></div>'
	)


def button(url, label):
	return (
		f'<p><a href="{url}" style="display:inline-block;padding:8px 16px;background:#1f4e79;'
		f'color:#fff;text-decoration:none;border-radius:4px">{escape_html(label)}</a></p>'
	)


def public_url(route, **params):
	from urllib.parse import urlencode

	query = urlencode({k: v for k, v in params.items() if v not in (None, "")})
	return get_url(route + (f"?{query}" if query else ""))


def access_key(doc):
	if not doc.get("access_key"):
		doc.db_set("access_key", frappe.generate_hash(length=24), update_modified=False)
	return doc.access_key


def recruiter_email(app_or_job):
	job = app_or_job if app_or_job.doctype == JOB else frappe.get_cached_doc(JOB, app_or_job.job_opening)
	return job.get("recruiter_email") or setting_email("recruitment_team_email")


def panel_emails(job):
	return [r.email for r in (job.get("panel_members") or []) if r.email] or [setting_email("recruitment_team_email")]


# ---------------------------------------------------------------- application lifecycle
def check_duplicates(app):
	"""Duplicate / cooling-off check (process doc): repeat applications,
	re-application within 12 months, alumni within 3 years of graduation,
	RA (consultant) within 2 years. Earlier outcomes are shown to the recruiter."""
	s = settings()
	or_filters = [["email", "=", app.email]]
	if app.get("phone"):
		or_filters.append(["phone", "=", app.phone])
	earlier = frappe.get_all(
		APP,
		filters=[["name", "!=", app.name or ""]],
		or_filters=or_filters,
		fields=["name", "job_title", "campus", "creation", "current_stage", "application_status", "last_decision_remarks"],
		order_by="creation desc",
	)
	notes, cooling = [], False
	reapply_months = cint(s.get("cooling_off_months")) or 12
	ra_years = cint(s.get("cooling_off_ra_years")) or 2
	for row in earlier:
		within = getdate(row.creation) >= getdate(add_months(nowdate(), -reapply_months))
		if in_process(row.application_status) or row.application_status == STATUS_ON_HOLD:
			notes.append(f"{row.name}: also applied for {row.job_title} ({row.campus}) — still {row.application_status} at {row.current_stage}.")
		else:
			notes.append(
				f"{row.name}: {row.job_title} ({row.campus}) on {getdate(row.creation)} — {row.application_status}"
				f" at {row.current_stage}. Feedback: {row.last_decision_remarks or '-'}"
			)
		if within and row.application_status in REJECTED_STATUSES:
			cooling = True
		if app.get("is_ra_position") and getdate(row.creation) >= getdate(add_years(nowdate(), -ra_years)):
			cooling = True
	if cint(app.get("is_alumni")) and app.get("graduation_year"):
		years = cint(s.get("cooling_off_alumni_years")) or 3
		if cint(getdate(nowdate()).year) - cint(app.graduation_year) < years:
			cooling = True
			notes.append(
				f"Alumni graduated in {app.graduation_year} — inside the {years}-year cooling-off period: "
				"exception approval + PoSH, DC and PO clearances are needed to go ahead."
			)
	app.duplicate_application = 1 if earlier else 0
	app.cooling_off_flag = 1 if cooling else 0
	app.previous_applications = "\n".join(notes)


def on_application_insert(app, method=None):
	# Attach the applicant's uploads (CV etc.) first: access_key() below uses db_set,
	# after which Frappe no longer sees the Attach values as changed and skips them,
	# so recruiters could not open the files. Same fix as ms_enablers.
	attach_files_to_document(app, "after_insert")
	job = frappe.get_doc(JOB, app.job_opening)
	access_key(app)
	send(
		app.email,
		f"Azim Premji University – Your Application ({app.full_name})",
		f"<p>Dear {escape_html(app.full_name)},</p>"
		"<p>Thank you for your interest in Azim Premji University.</p>"
		"<p>This is an acknowledgment that we have received your application.</p>"
		"<p>We will get in touch with you if we have any clarification to seek or any other specific message for you.</p>",
		APP,
		app.name,
	)
	flag = ""
	if app.cooling_off_flag:
		flag = "<p style='color:#b91c1c'><b>Cooling-off / duplicate check:</b> needs your attention.</p>"
	elif app.duplicate_application:
		flag = "<p style='color:#b45309'><b>Earlier application(s) found</b> — see the application.</p>"
	send(
		recruiter_email(job),
		f"New University application {app.name} – {app.full_name} – {job.job_title}",
		f"<p>A new application was received for <b>{escape_html(job.job_title)}</b> ({escape_html(job.name)}).</p>"
		f"{flag}<p>Next step: <b>{HR_REVIEW}</b>.</p>{button(get_url_to_form(APP, app.name), 'Open application')}",
		APP,
		app.name,
	)


def required_documents(job):
	"""Annexure 2 of both process documents."""
	if job.track == "Teaching":
		if job.programme == "PG":
			return [
				"Covering letter (subject area of interest + professional statement of purpose)",
				"A short note (1–2 pages) on why you wish to join the University",
				"Curriculum Vitae",
				"Two samples of scholarship (or reflections on experience, practitioners only)",
				"Two recommendation letters (emailed directly by the referees)",
				"Completed Information Summary Sheet",
			]
		return [
			"A short note (1–2 pages) on why you wish to join the University",
			"Teaching and research statements",
			"Curriculum Vitae",
			"Two samples of scholarship (articles, chapters, books or any other)",
			"Two letters of recommendation (emailed directly by the referees)",
			"Completed Information Summary Sheet",
		]
	if job.non_teaching_category == "Academic Resource Centre (ARC)":
		return ["Curriculum Vitae", "Information Summary Sheet", "Two recommendation letters"]
	if job.non_teaching_category == "Academic Associate":
		return [
			"Curriculum Vitae",
			"A short note (1–2 pages) on why you wish to join the University",
			"One sample of scholarship",
			"Two letters of recommendation",
			"Information Summary Sheet",
		]
	return ["Curriculum Vitae", "Application form"]


def log(app, stage, outcome, remarks=""):
	by = frappe.session.user if frappe.session.user != "Guest" else "Panel (feedback form)"
	app.append(
		"stage_log",
		{"stage": stage, "outcome": outcome, "remarks": remarks, "decided_by": by, "decided_on": now_datetime()},
	)
	if remarks:
		app.last_decision_remarks = remarks


def _assert_open(app):
	if app.application_status in CLOSED_STATUSES:
		frappe.throw(_("This application is closed ({0}).").format(app.application_status))


def next_stage(app):
	flow = flow_for(frappe.get_cached_doc(JOB, app.job_opening))
	if app.current_stage in flow:
		i = flow.index(app.current_stage)
		return flow[i + 1] if i + 1 < len(flow) else OFFER_DOCS
	return None


@frappe.whitelist(methods=["POST"])
def decide(application, decision, remarks="", target_job=None, send_regret_now=0, spoke_to_candidate=0, regret_type="General"):
	"""Recruiter / panel decision on the current stage.
	decision: Shortlist (next stage) | Reject | On Hold | Resume | Transfer (to target_job)."""
	app = frappe.get_doc(APP, application)
	app.check_permission("write")
	return apply_decision(app, decision, remarks, target_job, send_regret_now, spoke_to_candidate, regret_type)


@frappe.whitelist()
def set_status(application, status, remarks=""):
	"""Decision > All Status: recruiter picks any Application status by hand (the field is read-only).
	The status-change hook in ms_university_events picks up the round / outcome and writes the stage log."""
	app = frappe.get_doc(APP, application)
	app.check_permission("write")
	options = [o for o in (frappe.get_meta(APP).get_field("application_status").options or "").split("\n") if o]
	if status not in options:
		frappe.throw(_("{0} is not a valid status.").format(status))
	if status == app.application_status:
		frappe.throw(_("The application is already {0}.").format(status))
	if remarks:
		app.last_decision_remarks = remarks
	app.application_status = status
	app.save()
	return {"current_stage": app.current_stage, "application_status": app.application_status}


def apply_decision(app, decision, remarks="", target_job=None, send_regret_now=0, spoke_to_candidate=0, regret_type="General"):
	_assert_open(app)
	app.flags.in_decision = True
	stage = app.current_stage
	job = frappe.get_doc(JOB, app.job_opening)
	if decision == "Shortlist":
		new_stage = next_stage(app)
		if not new_stage or stage in OFFER_STAGES:
			frappe.throw(_("Use the Fitment to move the offer stages."))
		log(app, stage, "Shortlisted", remarks)
		app.current_stage = new_stage
		app.application_status = new_stage
		app.save()
		on_stage_entered(app, job, new_stage)
		notify_after_discussion(app, job, stage)
	elif decision == "Reject":
		flow = flow_for(job)
		if recruiter_must_call(flow, stage) and not cint(spoke_to_candidate):
			frappe.throw(_("From {0} onwards please speak to the candidate first, then tick “Spoke to candidate”.").format(
				PANEL if PANEL in flow else "the final rounds"))
		log(app, stage, "Rejected", remarks)
		app.application_status = STATUS_REJECTED
		app.regret_type = regret_type or "General"
		delay = 0 if cint(send_regret_now) else cint(settings().get("regret_delay_days"))
		app.regret_due_on = add_days(nowdate(), delay)
		app.save()
		if delay == 0:
			send_regret(app)
		send(
			recruiter_email(job),
			f"{app.name} {app.full_name} – rejected at {stage}",
			f"<p>{escape_html(app.full_name)} was marked <b>Rejected</b> at <b>{stage}</b>.</p>"
			f"<p>Regret email: {'sent now' if delay == 0 else f'goes out on {app.regret_due_on}'}.</p>"
			f"<p>Remarks: {escape_html(remarks or '-')}</p>"
			+ ("<p>Referral profile — please inform the referee of the outcome.</p>" if app.source == "Referral" else ""),
			APP,
			app.name,
		)
	elif decision == "On Hold":
		log(app, stage, "On Hold", remarks)
		app.application_status = STATUS_ON_HOLD
		app.save()
	elif decision == "Resume":
		log(app, stage, "Resumed", remarks)
		app.application_status = stage
		app.save()
	elif decision == "Transfer":
		transfer(app, target_job, remarks)
	else:
		frappe.throw(_("Unknown decision {0}").format(decision))
	return {"current_stage": app.current_stage, "application_status": app.application_status}


def transfer(app, target_job, remarks=""):
	if not target_job or target_job == app.job_opening:
		frappe.throw(_("Choose the other job opening to transfer to."))
	target = frappe.get_doc(JOB, target_job)
	old = app.job_opening
	log(app, app.current_stage, f"Transferred to {target_job}", remarks)
	app.job_opening = target_job
	app.transferred_from = old
	app.application_status = FUNCTIONAL_REVIEW
	# HR review was done already — the new job's functional review looks at it.
	app.current_stage = FUNCTIONAL_REVIEW
	app.save()
	send(
		recruiter_email(target),
		f"Application {app.name} transferred to {target.job_title}",
		f"<p>{escape_html(app.full_name)} was found suitable for <b>{escape_html(target.job_title)}</b> "
		f"and moved from {old}. Earlier feedback stays on the application.</p>"
		f"<p>Remarks: {escape_html(remarks or '-')}</p>{button(get_url_to_form(APP, app.name), 'Open application')}",
		APP,
		app.name,
	)


def on_stage_entered(app, job, stage):
	"""Notifications for the stage the candidate just entered."""
	form = button(get_url_to_form(APP, app.name), "Open application")
	if stage == FUNCTIONAL_REVIEW:
		send(
			panel_emails(job),
			f"CV for functional review – {app.full_name} – {job.job_title}",
			f"<p>Please review the application of <b>{escape_html(app.full_name)}</b> for "
			f"<b>{escape_html(job.job_title)}</b> for academic / functional relevance.</p>"
			"<p>If the profile suits another position, please shortlist it with the feedback "
			"“relevant for &lt;role&gt;” instead of rejecting it.</p>" + form,
			APP,
			app.name,
		)
	elif stage in INTERVIEW_STAGES:
		extra = ""
		if stage == "Recruiter Round":
			extra = "<p>Discuss notice period, current / expected CTC, relocation, education and employment. Write to the C&B team for parity if the compensation is on the higher end.</p>"
		if stage == LEADER:
			extra = "<p>The consolidated feedback sheet is ready on the application (Print → University Consolidated Feedback).</p>"
			if needs_reference_check(job):
				extra += "<p>Please start the <b>reference check</b> now (supervisor in current / previous organisation).</p>"
			extra += "<p>Share the medical fitness self-declaration with the panel.</p>"
		send(
			recruiter_email(job),
			f"Schedule {stage} – {app.full_name} ({app.name})",
			f"<p><b>{escape_html(app.full_name)}</b> moved to <b>{stage}</b> for {escape_html(job.job_title)}.</p>"
			f"<p>Please create a University Interview Schedule for this round.</p>{extra}{form}",
			APP,
			app.name,
		)
		if stage == DIRECTOR_ROUND:
			request_offer_documents(app, job)
		# The Information Summary Sheet is part of the application (Registration) form now: no later request.
	elif stage == OFFER_DOCS:
		start_offer(app, job)


def request_information_summary(app, job=None):
	job = job or frappe.get_doc(JOB, app.job_opening)
	url = public_url(ISS_ROUTE, app_id=app.name, key=access_key(app))
	send(
		app.email,
		f"Azim Premji University – Information Summary Sheet ({app.name})",
		f"<p>Dear {escape_html(app.full_name)},</p><p>As the next step for <b>{escape_html(job.job_title)}</b>, "
		"please fill the Information Summary Sheet (teaching / research experience, publications and three references).</p>"
		+ button(url, "Fill the Information Summary Sheet"),
		APP,
		app.name,
	)
	app.db_set("information_summary_requested_on", now_datetime(), update_modified=False)


OFFER_DOC_TICKS = {
	"chk_payslips": ("payslip_1", "payslip_2", "payslip_3"),
	"chk_last_offer_letter": ("offer_or_revision_letter",),
	"chk_medical_fitness": ("medical_fitness_form",),
	"chk_application_form": ("signed_application_form",),
	"chk_photograph": ("photograph",),
}
DIRECTOR_ROUND = "Director Round"


def tick_fitment(fitment, doc):
	"""Tick the Fitment checklist for the offer documents in an upload."""
	for field, sources in OFFER_DOC_TICKS.items():
		if any(doc.get(f) for f in sources):
			fitment.set(field, 1)
	if fitment.offer_status == "Documents Requested":
		fitment.offer_status = "Documents Received"


def request_offer_documents(app, job):
	"""Ask the candidate for the offer documents. Sent once: before the Director round,
	or at the end of the process for flows without one."""
	if app.get("offer_documents_requested_on"):
		return
	url = public_url(UPLOAD_ROUTE, app_id=app.name, key=access_key(app))
	docs = (
		"<li>Last three months' payslips</li><li>Last offer letter / compensation revision letter / contract letter (whichever is latest)</li>"
		"<li>Self-declaration of medical fitness form</li><li>Signed application form</li><li>A passport size photograph</li>"
	)
	send(
		app.email,
		f"Azim Premji University – Documents needed ({app.name})",
		f"<p>Dear {escape_html(app.full_name)},</p><p>As the next step for <b>{escape_html(job.job_title)}</b>, "
		f"please upload these documents:</p><ul>{docs}</ul>"
		+ button(url, "Upload documents"),
		APP,
		app.name,
	)
	app.db_set("offer_documents_requested_on", now_datetime(), update_modified=False)


def start_offer(app, job):
	"""Final round cleared: create the Fitment; ask for documents if not already asked before the Director round."""
	app.db_set("application_status", STATUS_SELECTED)
	fitment = frappe.get_doc({"doctype": FITMENT, "application": app.name})
	fitment.insert(ignore_permissions=True)
	app.db_set("fitment", fitment.name)
	early = frappe.get_all(
		"University Document Collection", filters={"application": app.name, "upload_type": "Offer Documents"}, pluck="name"
	)
	if early:
		for n in early:
			tick_fitment(fitment, frappe.get_doc("University Document Collection", n))
		fitment.save(ignore_permissions=True)
	request_offer_documents(app, job)
	senior = cint(app.get("total_experience_years")) > 12
	send(
		recruiter_email(job),
		f"Offer process started – {app.full_name} ({app.name})",
		f"<p>{escape_html(app.full_name)} cleared all rounds. Fitment <b>{fitment.name}</b> was created "
		"and the offer documents " + ("are in" if early else "were requested from the candidate") + ".</p>"
		"<p>Please ask the School Director / Function Head for the <b>Date of Joining</b> and <b>Supervisor</b>.</p>"
		+ ("<p><b>More than 12 years' experience:</b> send the parity email to the People Function Lead first.</p>" if senior else "")
		+ button(get_url_to_form(FITMENT, fitment.name), "Open fitment"),
		FITMENT,
		fitment.name,
	)


# Rounds after which a shortlisted candidate is asked for recommendation letters
# (Teaching panel presentation, Academic Associate director round, ARC demo).
def recommendation_round(job, stage):
	if job.get("track") == "Teaching":
		# PG has no panel round: letters are asked after the last round before the Leader round.
		flow = flow_for(job)
		return stage == (PANEL if PANEL in flow else flow[flow.index(LEADER) - 1])
	category = job.get("non_teaching_category")
	return (category == "Academic Associate" and stage == "Director Round") or (
		category == "Academic Resource Centre (ARC)" and stage == "Demo Class / Workshop"
	)


def notify_after_discussion(app, job, stage):
	"""Auto email to a candidate shortlisted after a discussion round: the
	recommendation-letter request after the rounds above, otherwise the update
	mail — except after the final round."""
	if stage not in INTERVIEW_STAGES:
		return
	name = escape_html(app.full_name)
	intro = (
		f"<p>Hi {name},</p><p>Greetings from Azim Premji University.</p>"
		"<p>This email is to keep you informed that the last discussion went well, and we would like to take "
		"your application forward for the next round of discussion.</p>"
	)
	outro = (
		"<p>We will get in touch with you soon for the next steps.</p>"
		"<p>Please do let us know in case you have any queries/clarifications.</p>"
	)
	if recommendation_round(job, stage):
		url = public_url(RECOMMENDATION_ROUTE, app_id=app.name, key=access_key(app))
		send(
			app.email,
			f"Azim Premji University – Requesting for recommendation letters ({app.full_name})",
			intro
			+ "<p>As the next step in the process, we request you to share the below link with your professional "
			"referees for the submission of two recommendation letters. The letters can be shared by your referee "
			"directly through the below link.</p>"
			+ button(url, "Recommendation Letter Submission Link")
			+ outro,
			APP,
			app.name,
		)
	elif stage != LEADER and stage not in (HEAD_TEACHING, HEAD_NON_TEACHING):
		send(
			app.email,
			f"Azim Premji University – Your Discussion ({app.full_name})",
			intro + outro,
			APP,
			app.name,
		)


def _regret_subject(app):
	return f"Azim Premji University – Your Application ({app.full_name})"


def _closed_vacancy_body(app):
	return (
		f"<p>Hi {escape_html(app.full_name)},</p><p>Greetings from Azim Premji University.</p>"
		"<p>Thank you for your interest in applying for a position with the University.</p>"
		"<p>This is to inform you that we have closed the vacancy and hence would not be able to currently take "
		"your application forward.</p>"
		"<p>We have your profile in our database and if a future opportunity arises that matches your profile, "
		"we will be in touch with you.</p>"
		"<p>We would like to once again thank you for your time and wish you the very best.</p>"
	)


@frappe.whitelist(methods=["POST"])
def send_hold_email(application):
	"""Manual hold email (CV review to final round)."""
	app = frappe.get_doc(APP, application)
	app.check_permission("write")
	send(
		app.email,
		_regret_subject(app),
		f"<p>Hi {escape_html(app.full_name)},</p><p>Greetings from Azim Premji University.</p>"
		"<p>We would like to inform you that your application is currently on hold due to some internal "
		"considerations.</p>"
		"<p>We will keep your application under consideration and get in touch with you, once there are any "
		"further developments.</p>"
		"<p>We would like to thank you for your patience and understanding.</p>",
		APP,
		app.name,
	)


@frappe.whitelist(methods=["POST"])
def send_closed_vacancy_regret(applications):
	"""Manual bulk regret for a closed vacancy. `applications` = list or JSON list of names."""
	names = frappe.parse_json(applications) if isinstance(applications, str) else applications
	sent = 0
	for name in names or []:
		app = frappe.get_doc(APP, name)
		app.check_permission("write")
		send(app.email, _regret_subject(app), _closed_vacancy_body(app), APP, app.name)
		sent += 1
	return sent


def send_regret(app):
	if app.get("regret_email_sent_on"):
		return
	if app.regret_type == "Polite":
		body = _closed_vacancy_body(app)
	else:
		body = (
			f"<p>Hi {escape_html(app.full_name)},</p>"
			"<p>Thank you for your interest in Azim Premji University. We appreciate the time and effort you have "
			"invested in exploring an opportunity with us.</p>"
			"<p>Unfortunately we will not be able to take your application forward at this point of time.</p>"
			"<p>We would like to thank you for your time, and we wish you the very best!</p>"
		)
	send(app.email, _regret_subject(app), body, APP, app.name)
	app.db_set("regret_email_sent_on", now_datetime(), update_modified=False)


# ---------------------------------------------------------------- offer stages (from the Fitment)
def set_offer_stage(app_name, stage, status=None, remarks=""):
	app = frappe.get_doc(APP, app_name)
	app.flags.in_decision = True
	log(app, app.current_stage, f"→ {stage}", remarks)
	app.current_stage = stage
	if status:
		app.application_status = status
	elif in_process(app.application_status):
		app.application_status = stage
	app.save(ignore_permissions=True)
	return app


# ---------------------------------------------------------------- JD approval (Job Opening, unit = UNIT)
# Process doc, "Creation and approval process of JDs": Draft → PF Lead review →
# Communications review (teaching only) → Recruitment Lead review → Posted
# (open for applications) → Closed (filled / deadline). jd_status drives the
# Job Opening's own Open / Closed status, so other units never see a half-approved JD.
def validate_job_opening(doc, method=None):
	"""doc_events validate for Job Opening; only touches University JDs."""
	if doc.unit != UNIT:
		return
	if not doc.flags.jd_transition:
		# jd_status moves only through submit_jd / approve_jd / send_back_jd / close_jd / daily().
		before = doc.get_doc_before_save()
		doc.jd_status = (before.jd_status if before else None) or JD_DRAFT
	if doc.university_school == "URC":
		doc.assignment_required = 1
	if doc.level in SENIOR_TEACHING + SENIOR_NON_TEACHING:
		doc.extra_leadership_round = 1
	doc.rounds_preview = " → ".join(flow_for(doc)) + " → Offer"
	doc.status = "Open" if doc.jd_status == JD_POSTED else "Closed"


def _jd(job):
	doc = frappe.get_doc(JOB, job) if isinstance(job, str) else job
	if doc.unit != UNIT:
		frappe.throw(_("{0} is not an Azim Premji University job opening.").format(doc.name))
	doc.check_permission("write")
	return doc


def _jd_approvers(job):
	# Only the Recruitment Lead approves a JD (PF Lead and Communications steps removed).
	return [(JD_RL, "recruitment_lead_email", "recruitment_lead")]


def _jd_save(job):
	job.flags.jd_transition = True
	job.save()


def _check_approver(setting_field):
	if "System Manager" in frappe.get_roles():
		return
	allowed = {e.strip().lower() for e in setting_email(setting_field).replace(";", ",").split(",") if e.strip()}
	email = (frappe.db.get_value("User", frappe.session.user, "email") or frappe.session.user).lower()
	if email not in allowed:
		frappe.throw(_("Only the approver set in University Settings can approve this step."), frappe.PermissionError)


def _jd_ask(job, status, setting_field):
	send(
		setting_email(setting_field),
		f"JD for review: {job.job_title} ({job.campus}) – {job.name}",
		f"<p>Please review the job description for <b>{escape_html(job.job_title)}</b> "
		f"({escape_html(job.campus)}, {escape_html(job.track)}).</p><p>Step: <b>{status}</b></p>"
		f"<p>Rounds: {escape_html(job.rounds_preview or '')}</p>"
		+ button(get_url_to_form(job.doctype, job.name), "Review the JD"),
		job.doctype,
		job.name,
	)


@frappe.whitelist(methods=["POST"])
def submit_jd(job):
	job = _jd(job)
	if job.jd_status != JD_DRAFT:
		frappe.throw(_("Only a Draft JD can be sent for review."))
	if not (job.description or "").strip():
		frappe.throw(_("Please write the job description first."))
	status, field, _x = _jd_approvers(job)[0]
	job.jd_status = status
	_jd_save(job)
	_jd_ask(job, status, field)
	return job.jd_status


@frappe.whitelist(methods=["POST"])
def approve_jd(job, comments=""):
	job = _jd(job)
	chain = _jd_approvers(job)
	steps = [c[0] for c in chain]
	if job.jd_status not in steps:
		frappe.throw(_("Nothing to approve at {0}.").format(job.jd_status))
	i = steps.index(job.jd_status)
	_check_approver(chain[i][1])
	prefix = chain[i][2]
	job.set(f"{prefix}_approved_by", frappe.session.user)
	job.set(f"{prefix}_approved_on", now_datetime())
	if comments:
		job.review_comments = ((job.review_comments or "") + f"\n{job.jd_status}: {comments}").strip()
	if i + 1 < len(chain):
		job.jd_status = chain[i + 1][0]
		_jd_save(job)
		_jd_ask(job, job.jd_status, chain[i + 1][1])
		return job.jd_status
	job.jd_status = JD_POSTED
	job.posted_on = now_datetime()
	_jd_save(job)
	send(
		job.recruiter_email or setting_email("recruitment_team_email"),
		f"JD approved and posted: {job.job_title} ({job.campus})",
		f"<p>All approvals are done. <b>{escape_html(job.job_title)}</b> is now open for applications.</p>"
		"<p>Please post it on the University website and update the JD records sheet.</p>"
		+ button(public_url(APPLICATION_ROUTE, job=job.name), "Application form for this job"),
		job.doctype,
		job.name,
	)
	return job.jd_status


@frappe.whitelist(methods=["POST"])
def send_back_jd(job, comments):
	job = _jd(job)
	if not comments:
		frappe.throw(_("Please say what needs to change."))
	job.review_comments = ((job.review_comments or "") + f"\nSent back at {job.jd_status}: {comments}").strip()
	job.jd_status = JD_DRAFT
	_jd_save(job)
	send(
		job.recruiter_email or setting_email("recruitment_team_email"),
		f"JD sent back: {job.job_title}",
		f"<p>The JD for <b>{escape_html(job.job_title)}</b> was sent back.</p><p>{escape_html(comments)}</p>"
		+ button(get_url_to_form(job.doctype, job.name), "Edit the JD"),
		job.doctype,
		job.name,
	)
	return job.jd_status


@frappe.whitelist(methods=["POST"])
def close_jd(job, reason="Position filled"):
	job = _jd(job)
	if job.jd_status == JD_CLOSED:
		frappe.throw(_("This position is already closed."))
	job.jd_status = JD_CLOSED
	job.closed_reason = reason
	_jd_save(job)
	send(
		[setting_email("recruitment_lead_email"), job.head_email],
		f"Position closed: {job.job_title} ({job.campus})",
		f"<p><b>{escape_html(job.job_title)}</b> was closed ({escape_html(reason)}). "
		"Please deactivate the JD on the website.</p>",
		job.doctype,
		job.name,
	)
	return job.jd_status


def job_opening_query(user=None):
	"""permission_query_conditions: University Recruiters (not System Managers) see only University JDs."""
	user = user or frappe.session.user
	roles = frappe.get_roles(user)
	if "System Manager" in roles or "University Recruiter" not in roles:
		return ""
	return f"`tabJob Opening`.`unit` = {frappe.db.escape(UNIT)}"


def job_opening_permission(doc, ptype=None, user=None):
	"""has_permission: same rule as job_opening_query for single documents.

	Frappe reads any falsy return (None included) as a deny, so other users get True."""
	roles = frappe.get_roles(user or frappe.session.user)
	if "System Manager" in roles or "University Recruiter" not in roles:
		return True
	return doc.unit == UNIT


# ---------------------------------------------------------------- scheduler
def daily():
	"""Regret emails that are due, and JDs past their deadline."""
	if not frappe.db.table_exists(APP):
		# University is not set up on this site yet.
		return
	for name in frappe.get_all(
		APP,
		filters={"application_status": ["in", REJECTED_STATUSES], "regret_due_on": ["<=", nowdate()], "regret_email_sent_on": ["is", "not set"]},
		pluck="name",
	):
		try:
			send_regret(frappe.get_doc(APP, name))
			frappe.db.commit()
		except Exception:
			frappe.db.rollback()
			frappe.log_error(title="UNIVERSITY_REGRET_EMAIL", message=frappe.get_traceback())
	for name in frappe.get_all(JOB, filters={"unit": UNIT, "jd_status": JD_POSTED, "closes_on": ["<", nowdate()]}, pluck="name"):
		try:
			job = frappe.get_doc(JOB, name)
			job.jd_status = JD_CLOSED
			job.flags.jd_transition = True
			job.closed_reason = "Deadline passed"
			job.save(ignore_permissions=True)
			frappe.db.commit()
		except Exception:
			frappe.db.rollback()
			frappe.log_error(title="UNIVERSITY_JD_DEADLINE", message=frappe.get_traceback())


# ---------------------------------------------------------------- guest helpers (web forms)
def _check_key(app_id, key):
	row = frappe.db.get_value(APP, app_id, ["name", "full_name", "job_title", "campus", "access_key", "email"], as_dict=True)
	if not row or not key or row.access_key != key:
		frappe.throw(_("This link is not valid. Please use the link in the email we sent you."), frappe.PermissionError)
	return row


@frappe.whitelist(allow_guest=True)
def get_candidate_context(app_id, key):
	row = _check_key(app_id, key)
	return {"applicant_name": row.full_name, "job_title": row.job_title, "campus": row.campus, "email": row.email}


@frappe.whitelist(allow_guest=True)
def get_feedback_context(schedule, key):
	row = frappe.db.get_value(
		SCHEDULE,
		schedule,
		["name", "application", "applicant_name", "job_title", "interview_round", "interview_date", "status", "feedback_key"],
		as_dict=True,
	)
	if not row or not key or row.feedback_key != key or row.status == "Cancelled":
		frappe.throw(_("This feedback link is not valid."), frappe.PermissionError)
	return {
		"application": row.application,
		"applicant_name": row.applicant_name,
		"job_title": row.job_title,
		"interview_round": row.interview_round,
		"interview_date": str(row.interview_date or ""),
		"submitted": frappe.get_all(FEEDBACK, filters={"interview_schedule": schedule}, pluck="panel_member_name"),
	}


@frappe.whitelist(allow_guest=True)
def open_jobs():
	return frappe.get_all(
		JOB,
		filters={"unit": UNIT, "jd_status": JD_POSTED},
		fields=["name", "job_title", "campus", "level", "track", "application_form", "university_school", "non_teaching_category", "closes_on"],
		order_by="job_title",
	)


@frappe.whitelist(allow_guest=True)
def jd_documents(job):
	"""Documents the JD asks every applicant to attach (shown on the application form after the Information Summary fields)."""
	if not frappe.db.exists(JOB, {"name": job, "unit": UNIT, "jd_status": JD_POSTED}):
		return []
	return frappe.get_all(
		"University JD Document",
		filters={"parent": job, "parenttype": JOB},
		fields=["document_name", "mandatory"],
		order_by="idx",
	)


@frappe.whitelist(methods=["POST"])
def send_presentation_guidelines(application, academician=0, practitioner=0):
	"""Recruiter triggers the panel presentation guideline document(s) for SOD: one per ticked box."""
	app = frappe.get_doc(APP, application)
	app.check_permission("write")
	_assert_open(app)
	if app.current_stage != PANEL or app.university_school != GUIDELINE_SCHOOL:
		frappe.throw(_("Guidelines are sent at the Panel Presentation round for {0} only.").format(GUIDELINE_SCHOOL))
	s = settings()
	picks = []
	if cint(academician):
		picks.append(("Academicians", s.get("guideline_academician")))
	if cint(practitioner):
		picks.append(("Practitioners", s.get("guideline_practitioner")))
	if not picks:
		frappe.throw(_("Tick at least one guideline: For Academicians or For Practitioners."))
	missing = [label for label, url in picks if not url]
	if missing:
		frappe.throw(_("Upload the guideline document for {0} in University Settings first.").format(", ".join(missing)))
	job = frappe.get_doc(JOB, app.job_opening)
	names = ", ".join(label for label, _u in picks)
	send(
		app.email,
		f"Azim Premji University – Panel presentation guidelines ({app.name})",
		f"<p>Dear {escape_html(app.full_name)},</p><p>For your panel presentation for <b>{escape_html(job.job_title)}</b>, "
		f"please find attached the guidelines for {escape_html(names)}.</p>",
		APP,
		app.name,
		attachments=[{"file_url": url} for _l, url in picks],
		cc=[recruiter_email(app)],
	)
	app.db_set(
		{
			"guideline_academician": cint(academician),
			"guideline_practitioner": cint(practitioner),
			"guidelines_sent_on": now_datetime(),
		},
		update_modified=False,
	)
	app.add_comment("Info", f"Presentation guidelines sent ({names}) by {frappe.session.user}")
	return names


@frappe.whitelist(allow_guest=True)
def jd_choices():
	"""All posted JDs as 'Title – Campus (JD id)', for the feedback form's 'Suitable for another role' drop-down."""
	return [
		f"{j.job_title} – {j.campus or ''} ({j.name})"
		for j in frappe.get_all(JOB, filters={"unit": UNIT, "jd_status": JD_POSTED}, fields=["name", "job_title", "campus"], order_by="job_title")
	]


# ---------------------------------------------------------------- setup (bench execute)
def setup():
	"""Role and settings defaults — idempotent. The email addresses are filled
	in University Settings on each site.
	bench --site ms.local execute ms_calendar.api.ms_university.setup"""
	if not frappe.db.exists("Role", RECRUITER_ROLE):
		frappe.get_doc({"doctype": "Role", "role_name": RECRUITER_ROLE, "desk_access": 1}).insert(ignore_permissions=True)
	s = frappe.get_single(SETTINGS)
	if not s.regret_delay_days and s.regret_delay_days != 0:
		s.regret_delay_days = 7
	s.save(ignore_permissions=True)
	frappe.db.commit()
	return "ok"


# ---------------------------------------------------------------- desk helpers
@frappe.whitelist()
def get_flow(application):
	"""Rounds for the application's job + where the candidate is (for the form header)."""
	app = frappe.get_doc(APP, application)
	app.check_permission("read")
	flow = flow_for(frappe.get_cached_doc(JOB, app.job_opening))
	return {
		"flow": flow + list(OFFER_STAGES),
		"current": app.current_stage,
		"next": next_stage(app) if app.current_stage in flow else None,
		"interview": app.current_stage in INTERVIEW_STAGES,
		"must_call": recruiter_must_call(flow, app.current_stage) if app.current_stage in flow else False,
		"needs_iss": False,  # collected on the Registration Form; the later sheet is no longer sent
		"panel_guidelines": app.current_stage == PANEL and app.university_school == GUIDELINE_SCHOOL,
	}


@frappe.whitelist(methods=["POST"])
def send_information_summary_link(application):
	app = frappe.get_doc(APP, application)
	app.check_permission("write")
	request_information_summary(app)
	return "sent"
