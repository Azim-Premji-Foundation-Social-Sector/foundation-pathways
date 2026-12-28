# Copyright (c) 2026, Azim Premji Foundation and contributors
# For license information, please see license.txt

"""Unit tests for the University recruitment flow (ms_calendar.api.ms_university).

Run (ms.local, nothing is committed — the test case rolls back):
	CI=1 bench --site ms.local run-tests --module ms_calendar.ms_calendar.doctype.university_application.test_university_application
"""

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_days, nowdate

from ms_calendar.api import ms_university as U
from ms_calendar.api import ms_university_events as E


EMAIL = "mahaveer.p@azimpremjifoundation.org"
_counter = {"n": 0}


def cand_email():
	"""Distinct candidates, same mailbox (plus-addressing)."""
	_counter["n"] += 1
	return f"mahaveer.p+univtest{_counter['n']}@azimpremjifoundation.org"


def make_job(posted=True, **kw):
	doc = {
		"doctype": U.JOB,
		"unit": U.UNIT,
		"job_title": kw.pop("job_title", "Assistant Professor – Sociology"),
		"campus": "Bangalore",
		"track": "Teaching",
		"programme": "UG",
		"university_school": "SSc",
		"level": "Assistant Professor",
		"description": "<p>Teach and research.</p>",
		"recruiter_name": "Test Recruiter",
		"recruiter_email": EMAIL,
		"head_name": "School Director",
		"head_email": EMAIL,
		"panel_members": [{"member_name": "Panel One", "email": EMAIL, "panel_role": "Faculty"}],
	}
	doc.update(kw)
	if doc["track"] == "Non-Teaching":
		doc.pop("programme", None)
		doc.pop("university_school", None)
	job = frappe.get_doc(doc).insert()
	if posted:
		job.db_set({"jd_status": U.JD_POSTED, "status": "Open"})
		job.reload()
	return job


def make_app(job, **kw):
	doc = {
		"doctype": U.APP,
		"job_opening": job.name,
		"full_name": kw.pop("full_name", "Test Candidate"),
		"email": kw.pop("email", None) or cand_email(),
		"phone": kw.pop("phone", None) or f"98450{_counter['n']:05d}",
		"date_of_birth": "1990-05-01",
		"cv": "/files/test-cv.pdf",
		"authorisation": 1,
		"total_experience_years": 6,
		"education": [{"degree": "PhD", "specialisation": "Sociology", "institution": "IIT Bombay", "year_of_completion": "2024"}],
	}
	doc.update(kw)
	return frappe.get_doc(doc).insert()


def schedule(app, members=("Panel One",)):
	app.reload()
	return frappe.get_doc({
		"doctype": U.SCHEDULE,
		"application": app.name,
		"interview_date": add_days(nowdate(), 2),
		"from_time": "10:00:00",
		"to_time": "11:00:00",
		"mode": "Online (MS Teams)",
		"meeting_link": "https://teams.microsoft.com/l/meetup-join/test",
		"panel_members": [{"member_name": m, "email": EMAIL} for m in members],
	}).insert()


def feedback(sched, recommendation="Shortlist for next round", is_final=1, name="Panel One"):
	return frappe.get_doc({
		"doctype": U.FEEDBACK,
		"interview_schedule": sched.name,
		"panel_member_name": name,
		"panel_member_email": EMAIL,
		"comments": "Good discussion.",
		"recommendation": recommendation,
		"is_final": is_final,
		"suggested_role": "Academic Associate" if recommendation == "Suitable for another role" else None,
	}).insert()



def call(doc, method, *args):
	"""Run a University form action the way the desk button does, then reload the doc."""
	getattr(E, method)(doc.name, *args)
	doc.reload()

class TestUniversityFlow(IntegrationTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		U.setup()
		s = frappe.get_single(U.SETTINGS)
		s.only_send_to = EMAIL
		s.sender_email = EMAIL
		s.regret_delay_days = 7
		s.save()
		frappe.clear_cache(doctype=U.SETTINGS)

	# ------------------------------------------------------------ rounds per track
	def test_round_outcome_statuses(self):
		self.assertTrue(U.in_process("Function Leader Round - Selected"))
		self.assertFalse(U.in_process("Function Leader Round - Rejected"))
		self.assertIn("Function Leader Round - Rejected", U.CLOSED_STATUSES)
		self.assertIn("Function Leader Round - Rejected", U.REJECTED_STATUSES)
		self.assertNotIn("Function Leader Round - Selected", U.CLOSED_STATUSES)

	def test_flow_teaching_variants(self):
		base = {"track": "Teaching", "campus": "Bangalore", "programme": "PG", "level": "Assistant Professor"}
		self.assertEqual(
			U.flow_for(base),
			["HR CV Review", "Functional CV Review", "Exploratory Round", "Recruiter Round", "Panel Presentation",
			 "Associate Director Round", "University Leader Round"],
		)
		# Bhopal UG: panel → University Leader directly.
		self.assertNotIn("Associate Director Round", U.flow_for(dict(base, campus="Bhopal", programme="UG")))
		self.assertIn("Associate Director Round", U.flow_for(dict(base, campus="Bhopal", programme="PG")))
		# URC (and SOE when ticked): assignment before the panel.
		urc = U.flow_for(dict(base, university_school="URC"))
		self.assertEqual(urc.index("Assignment Round") + 1, urc.index("Panel Presentation"))
		# Professors meet the Head of University.
		self.assertEqual(U.flow_for(dict(base, level="Professor"))[-1], "Head of University Round")

	def test_flow_non_teaching_variants(self):
		nt = {"track": "Non-Teaching"}
		self.assertEqual(
			U.flow_for(dict(nt, non_teaching_category="General Operations")),
			["HR CV Review", "Functional CV Review", "Recruiter Round", "Exploratory Round", "Function Leader Round", "University Leader Round"],
		)
		self.assertEqual(U.flow_for(dict(nt, non_teaching_category="General Operations", level="Director"))[-1], "Head of University / CPO Round")
		self.assertIn("Demo Class / Workshop", U.flow_for(dict(nt, non_teaching_category="Academic Resource Centre (ARC)")))
		bridge = U.flow_for(dict(nt, non_teaching_category="Bridge Programme"))
		self.assertEqual(bridge.index("Written Test") + 1, bridge.index("Exploratory Round"))
		self.assertIn("Director Round", U.flow_for(dict(nt, non_teaching_category="Academic Associate")))
		self.assertTrue(U.needs_reference_check(dict(nt, non_teaching_category="General Operations")))
		self.assertFalse(U.needs_reference_check(dict(nt, non_teaching_category="Academic Associate")))

	# ------------------------------------------------------------ JD approval
	def test_jd_approvers_recruitment_lead_only(self):
		job = make_job(posted=False)
		self.assertEqual([a[0] for a in U._jd_approvers(job)], [U.JD_RL])

	def test_jd_approval_chain_teaching_and_non_teaching(self):
		job = make_job(posted=False)
		self.assertEqual(job.jd_status, U.JD_DRAFT)
		self.assertEqual(job.status, "Closed")  # a JD under review is not open for applications
		self.assertIn("Panel Presentation", job.rounds_preview)
		self.assertEqual(U.submit_jd(job.name), U.JD_RL)  # only the Recruitment Lead approves
		self.assertEqual(U.send_back_jd(job.name, "Fix the tone"), U.JD_DRAFT)
		U.submit_jd(job.name)
		self.assertEqual(U.approve_jd(job.name, "Looks good"), U.JD_POSTED)
		job.reload()
		self.assertEqual(job.status, "Open")
		self.assertTrue(job.posted_on)

		ops = make_job(posted=False, track="Non-Teaching", non_teaching_category="General Operations", level="Coordinator", job_title="Admissions Coordinator")
		self.assertEqual(U.submit_jd(ops.name), U.JD_RL)
		self.assertEqual(U.approve_jd(ops.name), U.JD_POSTED)
		self.assertEqual(U.close_jd(ops.name, "Position filled"), U.JD_CLOSED)
		ops.reload()
		self.assertEqual(ops.status, "Closed")

	def test_other_units_job_openings_untouched(self):
		field = frappe.get_doc({"doctype": "Job Opening", "job_title": "Field test opening", "unit": "Field", "status": "Open"}).insert()
		self.assertEqual(field.status, "Open")
		self.assertFalse(field.jd_status)
		self.assertFalse(field.rounds_preview)
		with self.assertRaises(frappe.ValidationError):
			U.approve_jd(field.name)

	def test_jd_status_cannot_be_set_by_a_plain_save(self):
		job = make_job(posted=False)
		job.jd_status = U.JD_POSTED
		job.save()
		self.assertEqual(job.jd_status, U.JD_DRAFT)
		self.assertEqual(job.status, "Closed")

	def test_only_the_set_approver_can_approve(self):
		job = make_job(posted=False)
		U.submit_jd(job.name)
		email = "univ.not.approver@example.com"
		if not frappe.db.exists("User", email):
			frappe.get_doc({"doctype": "User", "email": email, "first_name": "Not Approver", "send_welcome_email": 0, "roles": [{"role": "University Recruiter"}]}).insert(ignore_permissions=True)
		frappe.set_user(email)
		try:
			self.assertTrue(frappe.has_permission(U.JOB, "write", job.name))  # so the refusal below is the approver check
			with self.assertRaises(frappe.PermissionError):
				U.approve_jd(job.name)
		finally:
			frappe.set_user("Administrator")
		self.assertEqual(frappe.db.get_value(U.JOB, job.name, "jd_status"), U.JD_RL)

	def test_permission_hook_allows_system_manager(self):
		job = make_job(posted=False)
		email = "univ.sysmgr@example.com"
		if not frappe.db.exists("User", email):
			frappe.get_doc({"doctype": "User", "email": email, "first_name": "Sys Mgr", "send_welcome_email": 0, "roles": [{"role": "System Manager"}]}).insert(ignore_permissions=True)
		frappe.set_user(email)
		try:  # a None from the hook was read as a deny, so a System Manager could not create or edit a JD
			self.assertIs(U.job_opening_permission(job), True)
			self.assertTrue(frappe.has_permission(U.JOB, "write", job.name))
		finally:
			frappe.set_user("Administrator")

	def test_cannot_apply_to_unposted_job(self):
		job = make_job(posted=False)
		with self.assertRaises(frappe.ValidationError):
			make_app(job)

	def test_expired_jd_closes_daily(self):
		job = make_job()
		job.db_set({"posted_on": add_days(nowdate(), -5), "closes_on": add_days(nowdate(), -1)})
		# daily() commits; run its JD part only.
		for name in frappe.get_all(U.JOB, filters={"unit": U.UNIT, "jd_status": U.JD_POSTED, "closes_on": ["<", nowdate()]}, pluck="name"):
			d = frappe.get_doc(U.JOB, name)
			d.jd_status = U.JD_CLOSED
			d.flags.jd_transition = True
			d.save()
		job.reload()
		self.assertEqual(job.jd_status, U.JD_CLOSED)
		self.assertEqual(job.status, "Closed")

	# ------------------------------------------------------------ the whole teaching flow
	def test_full_teaching_flow_to_onboarding(self):
		job = make_job(level="Assistant Professor")
		app = make_app(job, current_address="Sarjapur Road", state="Karnataka", annual_ctc=900000, expected_ctc=1200000)
		self.assertEqual((app.current_stage, app.application_status), (U.HR_REVIEW, U.STATUS_NEW))
		self.assertTrue(app.access_key)

		U.decide(app.name, "Shortlist", "Relevant profile")  # HR → Functional
		U.decide(app.name, "Shortlist", "Good subject fit")  # Functional → Exploratory
		app.reload()
		self.assertEqual(app.current_stage, "Exploratory Round")

		# Interview rounds: the panel's final feedback moves the candidate on.
		for expected_next in ("Recruiter Round", "Panel Presentation", "Associate Director Round", "University Leader Round"):
			sched = schedule(app, members=("Panel One", "Panel Two"))
			self.assertEqual(sched.interview_round, app.current_stage)
			call(sched, "send_invites")
			self.assertTrue(sched.feedback_link and sched.feedback_key in sched.feedback_link)
			feedback(sched, is_final=0, name="Panel Two")  # an individual note doesn't move anyone
			app.reload()
			self.assertNotEqual(app.current_stage, expected_next)
			feedback(sched, is_final=1)
			app.reload()
			self.assertEqual(app.current_stage, expected_next)
			self.assertEqual(frappe.db.get_value(U.SCHEDULE, sched.name, "status"), "Completed")
			if expected_next == "Associate Director Round":
				# Teaching: the Information Summary Sheet is asked for after the panel round.
				self.assertTrue(app.information_summary_requested_on)

		iss = frappe.get_doc({
			"doctype": U.ISS, "application": app.name, "expected_salary": "12 LPA",
			"references": [{"referee_name": "Prof. A", "email": EMAIL}],
		}).insert()
		app.reload()
		self.assertEqual(app.information_summary, iss.name)

		# Last round → offer: Fitment created, documents asked for.
		sched = schedule(app)
		feedback(sched)
		app.reload()
		self.assertEqual((app.current_stage, app.application_status), (U.OFFER_DOCS, U.STATUS_SELECTED))
		fit = frappe.get_doc(U.FITMENT, app.fitment)
		self.assertEqual(fit.offer_status, "Documents Requested")
		self.assertEqual(fit.candidate_name, app.full_name)
		self.assertEqual(fit.employment_category, "Teaching Member")
		self.assertFalse(fit.reference_check_required)  # teaching: recommendation letters instead
		self.assertTrue(fit.chk_info_summary)

		frappe.get_doc({"doctype": U.DOCS, "application": app.name, "payslip_1": "/files/p1.pdf", "offer_or_revision_letter": "/files/o.pdf"}).insert()
		fit.reload()
		self.assertEqual(fit.offer_status, "Documents Received")
		self.assertTrue(fit.chk_payslips and fit.chk_last_offer_letter)

		with self.assertRaises(frappe.ValidationError):
			call(fit, "send_to_cb")  # DOJ + supervisor are required
		fit.reload()
		fit.date_of_joining = add_days(nowdate(), 30)
		fit.reporting_manager = "School Director"
		fit.save()
		call(fit, "send_to_cb")
		self.assertEqual(frappe.db.get_value(U.APP, app.name, "current_stage"), U.OFFER_FITMENT)
		call(fit, "mark_offer_released", 1500000)
		call(fit, "mark_offer_accepted")
		app.reload()
		self.assertEqual((app.current_stage, app.application_status), (U.OFFER_ACCEPTED, U.STATUS_OFFER_ACCEPTED))
		call(fit, "hand_to_onboarding")
		app.reload()
		self.assertEqual((app.current_stage, app.application_status), (U.ONBOARDING, U.STATUS_JOINED))
		self.assertGreaterEqual(len(app.stage_log), 10)
		# Consolidated feedback print renders every round.
		html = frappe.get_print(U.APP, app.name, print_format="University Consolidated Feedback")
		for rnd in ("Exploratory Round", "Panel Presentation", "University Leader Round"):
			self.assertIn(rnd, html)

	def test_non_teaching_offer_needs_reference_check(self):
		job = make_job(track="Non-Teaching", non_teaching_category="General Operations", level="Coordinator", job_title="Placement Coordinator")
		app = make_app(job)
		app.db_set("current_stage", U.LEADER)
		U.decide(app.name, "Shortlist", "Final round cleared")
		app.reload()
		fit = frappe.get_doc(U.FITMENT, app.fitment)
		self.assertTrue(fit.reference_check_required)
		fit.date_of_joining, fit.reporting_manager = add_days(nowdate(), 20), "Function Head"
		fit.save()
		with self.assertRaises(frappe.ValidationError):
			call(fit, "send_to_cb")
		fit.reload()
		fit.reference_check_status = "Done - Positive"
		fit.save()
		call(fit, "send_to_cb")
		self.assertEqual(fit.offer_status, "Fitment Sent to C&B")

	def test_parity_needed_above_12_years(self):
		job = make_job()
		app = make_app(job, total_experience_years=15)
		app.db_set("current_stage", U.LEADER)
		U.decide(app.name, "Shortlist")
		fit = frappe.get_doc(U.FITMENT, frappe.db.get_value(U.APP, app.name, "fitment"))
		self.assertTrue(fit.parity_required)
		fit.date_of_joining, fit.reporting_manager = add_days(nowdate(), 20), "Director"
		fit.save()
		with self.assertRaises(frappe.ValidationError):
			call(fit, "send_to_cb")

	# ------------------------------------------------------------ reject / regret
	def test_reject_early_schedules_regret_after_delay(self):
		app = make_app(make_job())
		U.decide(app.name, "Reject", "Not relevant")
		app.reload()
		self.assertEqual(app.application_status, U.STATUS_REJECTED)
		self.assertEqual(str(app.regret_due_on), add_days(nowdate(), 7))
		self.assertFalse(app.regret_email_sent_on)
		U.send_regret(app)
		app.reload()
		self.assertTrue(app.regret_email_sent_on)
		with self.assertRaises(frappe.ValidationError):
			U.decide(app.name, "Shortlist")  # closed

	def test_reject_after_panel_needs_call_and_can_send_now(self):
		app = make_app(make_job())
		app.db_set("current_stage", "Associate Director Round")
		with self.assertRaises(frappe.ValidationError):
			U.decide(app.name, "Reject", "Not a fit")
		U.decide(app.name, "Reject", "Not a fit", spoke_to_candidate=1, send_regret_now=1, regret_type="Polite")
		app.reload()
		self.assertTrue(app.regret_email_sent_on)
		self.assertEqual(app.regret_type, "Polite")

	def test_final_feedback_reject_and_other_role(self):
		job = make_job()
		app = make_app(job)
		app.db_set("current_stage", "Exploratory Round")
		feedback(schedule(app), recommendation="Suitable for another role")
		app.reload()
		self.assertEqual(app.application_status, U.STATUS_ON_HOLD)
		self.assertIn("Academic Associate", app.last_decision_remarks)
		U.decide(app.name, "Resume", "")
		app.reload()
		app.db_set("current_stage", "Recruiter Round")
		feedback(schedule(app), recommendation="Reject")
		app.reload()
		self.assertEqual(app.application_status, U.STATUS_REJECTED)
		self.assertTrue(app.regret_due_on)

	# ------------------------------------------------------------ transfer / hold
	def test_transfer_and_on_hold(self):
		job = make_job()
		other = make_job(job_title="Academic Associate – SOE", track="Non-Teaching", non_teaching_category="Academic Associate", level="Associate")
		app = make_app(job)
		U.decide(app.name, "On Hold", "Waiting")
		self.assertEqual(frappe.db.get_value(U.APP, app.name, "application_status"), U.STATUS_ON_HOLD)
		U.decide(app.name, "Transfer", "Better fit for AA", target_job=other.name)
		app.reload()
		self.assertEqual((app.job_opening, app.transferred_from, app.current_stage), (other.name, job.name, U.FUNCTIONAL_REVIEW))
		self.assertEqual(app.application_status, U.FUNCTIONAL_REVIEW)
		with self.assertRaises(frappe.ValidationError):
			U.decide(app.name, "Transfer", "", target_job=other.name)  # same job

	# ------------------------------------------------------------ duplicates / cooling-off
	def test_duplicate_and_cooling_off(self):
		job = make_job()
		email = cand_email()
		first = make_app(job, email=email, phone="9000000001")
		U.decide(first.name, "Reject", "Not relevant")
		again = make_app(job, email=email, phone="9000000001")
		self.assertTrue(again.duplicate_application)
		self.assertTrue(again.cooling_off_flag)
		self.assertIn(first.name, again.previous_applications)
		self.assertIn("Not relevant", again.previous_applications)

		alum = make_app(job, is_alumni=1, graduation_year=str(int(nowdate()[:4]) - 1))
		self.assertTrue(alum.cooling_off_flag)
		self.assertIn("PoSH", alum.previous_applications)
		old_alum = make_app(job, is_alumni=1, graduation_year=str(int(nowdate()[:4]) - 5))
		self.assertFalse(old_alum.cooling_off_flag)

	# ------------------------------------------------------------ feedback rules
	def test_feedback_locked_and_one_final(self):
		app = make_app(make_job())
		app.db_set("current_stage", "Exploratory Round")
		sched = schedule(app)
		fb = feedback(sched, is_final=0)
		frappe.set_user("Guest")
		try:
			fb2 = frappe.get_doc(U.FEEDBACK, fb.name)
			fb2.comments = "changed"
			with self.assertRaises(frappe.ValidationError):
				fb2.save(ignore_permissions=True)
			bad = frappe.get_doc({"doctype": U.FEEDBACK, "interview_schedule": sched.name, "panel_member_name": "X",
								  "comments": "c", "recommendation": "Reject", "feedback_key": "wrong"})
			with self.assertRaises(frappe.PermissionError):
				bad.insert(ignore_permissions=True)
			good = frappe.get_doc({"doctype": U.FEEDBACK, "interview_schedule": sched.name, "panel_member_name": "Guest Panel",
								   "comments": "ok", "recommendation": "Shortlist for next round", "feedback_key": sched.feedback_key})
			good.insert(ignore_permissions=True)
			self.assertFalse(good.feedback_key)  # never stored
			# The panel's FINAL feedback from the web form (Guest) moves the candidate on.
			final = frappe.get_doc({"doctype": U.FEEDBACK, "interview_schedule": sched.name, "panel_member_name": "Guest Lead",
									"comments": "ok", "recommendation": "Shortlist for next round", "is_final": 1,
									"feedback_key": sched.feedback_key})
			final.insert(ignore_permissions=True)
		finally:
			frappe.set_user("Administrator")
		app.reload()
		self.assertEqual(app.current_stage, "Recruiter Round")
		self.assertEqual(app.stage_log[-1].decided_by, "Panel (feedback form)")
		with self.assertRaises(frappe.ValidationError):
			feedback(sched, is_final=1, name="Someone else")

	def test_schedule_only_in_interview_stage(self):
		app = make_app(make_job())  # at HR CV Review
		with self.assertRaises(frappe.ValidationError):
			schedule(app)

	def test_reschedule_and_cancel(self):
		app = make_app(make_job())
		app.db_set("current_stage", "Exploratory Round")
		sched = schedule(app)
		call(sched, "send_invites")
		call(sched, "reschedule", add_days(nowdate(), 3), "14:00:00", "15:00:00")
		self.assertEqual((sched.status, sched.invite_sequence), ("Rescheduled", 1))
		self.assertIn("SEQUENCE:1", E._ics(sched))
		call(sched, "cancel_interview", "Panel unavailable")
		self.assertEqual(sched.status, "Cancelled")
		with self.assertRaises(frappe.PermissionError):
			U.get_feedback_context(sched.name, sched.feedback_key)

	# ------------------------------------------------------------ guest links + email guard
	def test_guest_links_need_the_key(self):
		app = make_app(make_job())
		self.assertEqual(U.get_candidate_context(app.name, app.access_key)["applicant_name"], app.full_name)
		with self.assertRaises(frappe.PermissionError):
			U.get_candidate_context(app.name, "wrong-key")

	def test_every_email_goes_only_to_the_test_address(self):
		before = frappe.db.count("Email Queue")
		U.send(["not-used@example.invalid", "another@example.invalid"], "Guard test", "<p>x</p>", cc=["cc@example.invalid"])
		app = make_app(make_job())
		U.decide(app.name, "Shortlist")
		rows = frappe.get_all("Email Queue", fields=["name", "sender"], order_by="creation desc", limit=frappe.db.count("Email Queue") - before)
		self.assertTrue(rows)
		for row in rows:
			self.assertIn(EMAIL, row.sender)
			recipients = frappe.get_all("Email Queue Recipient", filters={"parent": row.name}, pluck="recipient")
			self.assertTrue(recipients)
			for r in recipients:
				self.assertEqual(r, EMAIL)
