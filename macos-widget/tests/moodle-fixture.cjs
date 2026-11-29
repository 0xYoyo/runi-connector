// Loaded only by the installer smoke test, in the bundled connector's process.
// Intercept all fetches there so synthetic credentials can never leave the machine.
const due = Number(process.env.WIDGET_TEST_DUE);
globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.hostname !== "moodle.runi.ac.il") throw new Error("Unexpected test host");
  if (url.pathname.endsWith("/admin/tool/mobile/launch.php")) {
    const token = Buffer.from("fixture:::" + "a".repeat(32)).toString("base64");
    return new Response(null, { status: 303, headers: { location: "moodlemobile://token=" + token } });
  }
  if (!url.pathname.endsWith("/webservice/rest/server.php")) throw new Error("Unexpected test path");
  const fn = new URLSearchParams(init.body).get("wsfunction");
  const base = url.origin + "/" + url.pathname.split("/")[1];
  const title = "Package smoke assignment";
  const replies = {
    core_webservice_get_site_info: { userid: 1, fullname: "Fixture Student", sitename: "Fixture" },
    core_enrol_get_users_courses: [{ id: 20, fullname: "Example", shortname: "Example-101-2027/1 - 20" }],
    core_calendar_get_action_events_by_timesort: { events: [{
      name: title + " is due", timesort: due, course: { fullname: "Example" }, url: base + "/mod/assign/view.php?id=7",
    }] },
    mod_assign_get_assignments: { courses: [{ id: 20, assignments: [{ id: 2, name: title, duedate: due, intro: "" }] }] },
    mod_assign_get_submission_status: { lastattempt: { submission: { status: "new" }, gradingstatus: "notgraded" } },
  };
  if (!(fn in replies)) throw new Error("Unexpected test operation: " + fn);
  return Response.json(replies[fn]);
};
