"""Widget data checks use only synthetic MCP replies."""

import datetime as dt
import unittest
from unittest.mock import Mock

from refresh import TZ, get_posts, get_tasks, require_current_year, submission_status


class WidgetFeedTests(unittest.TestCase):
    def test_piazza_is_optional(self):
        for state in ("not connected", "saved password rejected", "unknown"):
            with self.subTest(state=state):
                client = Mock()
                self.assertIsNone(get_posts(client, [], [f"Piazza: {state}"]))
                client.tool.assert_not_called()
        for state in ("signed in", "login saved"):
            client = Mock()
            client.tool.return_value = "No Piazza classes found on your account."
            self.assertEqual(get_posts(client, [], [f"Piazza: {state}"]), [])
            client.tool.assert_called_once_with("piazza_list_classes")

    def test_future_unsubmitted_assignment_keeps_calendar_link(self):
        client = Mock()
        now = dt.datetime.now(TZ)
        year = now.year + int(now.month >= 8)
        base = f"https://moodle.runi.ac.il/{year}"
        status = f"Reichman: login saved; Moodle signed in ({base})"
        link = base + "/mod/assign/view.php?id=7"
        date = "Wed, 1 Apr 2099, 18:30"
        client.tool.side_effect = [
            "Test's courses (1):\n- Example | course no. 101 | moodle id 20",
            status,
            f"Due in the next 120 days:\n- {date} — Example: HW1 is due ({link})",
            f"Example — assignments\n## HW1\nDue: {date}\n## HW2\nDue: {date}\n## HW3\nDue: {date}\n## HW0\nDue: Mon, 1 Jan 2001, 12:00",
            f"Example\n## HW10 (due {date})\nSubmission: submitted\nGrade: 80\n## HW1 (due {date})\nSubmission: draft · grading: notgraded\nGrade: not graded yet",
            f"Example\n## HW2 (due {date})\nSubmission: submitted, last changed {date}\nGrade: not graded yet",
            "Error: Cannot read properties of null",
            status,
        ]
        tasks = get_tasks(client)
        self.assertEqual(
            [(t["title"], t["url"], t["draft"], t["statusUnknown"]) for t in tasks],
            [("HW1", link, True, False), ("HW3", f"{base}/course/view.php?id=20", False, True)],
        )
        names = [
            call.kwargs["assignment"]
            for call in client.tool.call_args_list
            if call.args == ("get_assignment_feedback",)
        ]
        self.assertEqual(names, ["HW1", "HW2", "HW3"])

    def test_previous_year_cannot_replace_snapshot(self):
        client = Mock()
        client.tool.return_value = (
            "Reichman: login saved; Moodle signed in (https://moodle.runi.ac.il/2026)"
        )
        with self.assertRaisesRegex(ValueError, "academic year"):
            require_current_year(client, dt.datetime(2026, 11, 29, tzinfo=TZ))

    def test_missing_feedback_marks_only_that_assignment_as_unverified(self):
        client = Mock()
        client.tool.return_value = "Error: Cannot read properties of null"
        self.assertEqual(submission_status(client, "20", "HW2", "no date"), "unknown")
