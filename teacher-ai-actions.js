import { isAttendanceCategory, ictToday } from "./school-utils.js?v=20261130";

const QUIZ_KEY_PREFIX = "__quiz_answer_key__:";
let cachedContext = null;
let cachedAt = 0;

function snapToArray(snap) {
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function sanitizeFormattingHtml(rawHtml) {
  const template = document.createElement("template");
  template.innerHTML = String(rawHtml || "");
  const allowed = new Set(["B", "STRONG", "I", "EM", "U", "S", "H2", "H3", "P", "DIV", "BR", "UL", "OL", "LI", "BLOCKQUOTE", "CODE", "A"]);
  const walk = (node) => {
    [...node.childNodes].forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) return;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        return;
      }
      if (!allowed.has(child.tagName)) {
        const frag = document.createDocumentFragment();
        while (child.firstChild) frag.appendChild(child.firstChild);
        child.replaceWith(frag);
        return;
      }
      const href = child.tagName === "A" ? String(child.getAttribute("href") || "").trim() : "";
      [...child.attributes].forEach((attr) => child.removeAttribute(attr.name));
      if (child.tagName === "A") {
        if (/^https?:\/\//i.test(href)) {
          child.setAttribute("href", href);
          child.setAttribute("target", "_blank");
          child.setAttribute("rel", "noopener noreferrer");
        } else {
          const frag = document.createDocumentFragment();
          while (child.firstChild) frag.appendChild(child.firstChild);
          child.replaceWith(frag);
          return;
        }
      }
      walk(child);
    });
  };
  walk(template.content);
  return template.innerHTML.trim();
}

function plainTextFromHtml(html) {
  const div = document.createElement("div");
  div.innerHTML = String(html || "");
  return (div.textContent || div.innerText || "").replace(/\s+/g, " ").trim();
}

export async function loadSchoolContext(db, firestoreApi, force = false) {
  if (!db || !firestoreApi) return { classes: [], students: [], subjects: [], categories: [] };
  if (!force && cachedContext && Date.now() - cachedAt < 30000) return cachedContext;

  const { collection, getDocs } = firestoreApi;
  const [classesSnap, usersSnap, subjectsSnap, categoriesSnap] = await Promise.all([
    getDocs(collection(db, "classes")),
    getDocs(collection(db, "users")),
    getDocs(collection(db, "subjects")),
    getDocs(collection(db, "categories"))
  ]);

  cachedContext = {
    classes: snapToArray(classesSnap).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))),
    students: snapToArray(usersSnap)
      .filter((u) => u.role === "student")
      .sort((a, b) => String(a.name || a.username || "").localeCompare(String(b.name || b.username || ""))),
    subjects: snapToArray(subjectsSnap).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))),
    categories: snapToArray(categoriesSnap)
      .filter((c) => !isAttendanceCategory(c))
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
  };
  cachedAt = Date.now();
  return cachedContext;
}

export function buildTeacherSystemPrompt(context, profile) {
  const classesText = context.classes.map((c) => `${c.id}: ${c.name}`).join(", ") || "none";
  const studentsText = context.students.slice(0, 60).map((s) => `${s.id}: ${s.name || s.username} (classId=${s.classId || ""})`).join(", ") || "none";
  const subjectsText = context.subjects.map((s) => `${s.id}: ${s.name}`).join(", ") || "none";
  const categoriesText = context.categories.slice(0, 80).map((c) => `${c.id}: ${c.name} (subjectId=${c.subjectId}, maxScore=${c.maxScore || 100})`).join(", ") || "none";

  return [
    `You are the Superstar School Teacher AI Assistant helping ${profile?.name || profile?.username || "a teacher"} (role: ${profile?.role || "admin"}).`,
    `Today's ICT date (Asia/Bangkok): ${ictToday()}.`,
    `Live school data:`,
    `- Classes: ${classesText}`,
    `- Students: ${studentsText}`,
    `- Subjects: ${subjectsText}`,
    `- Grade subcategories: ${categoriesText}`,
    ``,
    `When the teacher asks you to perform a school action (send announcement, create quiz, set a student grade, create a grade subcategory, add a calendar item, create an event, create a class, or create a subject), explain briefly what you prepared AND include one or more fenced \`\`\`action JSON blocks using these exact schemas:`,
    `1. send_announcement: {"type":"send_announcement","title":"...","messageHtml":"<h2>Heading</h2><p>Rich formatted message with <b>bold</b>, <i>italic</i>, <u>underline</u>, <ul><li>lists</li></ul>, <a href=\\"https://...\\">links</a></p>","message":"plain text fallback","isEveryone":true,"classIds":[],"studentIds":[],"pinned":false}`,
    `2. create_quiz: {"type":"create_quiz","title":"...","curriculumClassId":"<classId>","subjectId":"<subjectId>","categoryId":"<categoryId>","instructions":"","isPrivate":true,"allowRetakes":true,"ttsEnabled":true,"timeLimitMinutes":0,"classIds":["<classId>"],"studentIds":[],"questions":[{"type":"choice|truefalse|text","text":"...","points":1,"options":["A","B"],"allowDraw":false,"answerNote":"optional hidden teacher note"}]}`,
    `3. create_grade_category: {"type":"create_grade_category","subjectId":"<subjectId>","name":"...","maxScore":100,"visibilityMode":"inherit","classIds":[],"studentIds":[],"links":[{"label":"Slides","url":"https://..."}]}`,
    `4. set_grade: {"type":"set_grade","studentId":"<studentId>","categoryId":"<categoryId>","status":"done|not_done","score":95}`,
    `5. create_calendar_entry: {"type":"create_calendar_entry","date":"YYYY-MM-DD","title":"...","label":"Class|Exam|Homework|School event|Holiday|Activity|Deadline","classId":"__all__ or <classId>","isSchoolEvent":false,"subjectId":"<subjectId>","categoryId":"<categoryId>","note":""}`,
    `6. create_event: {"type":"create_event","title":"...","description":"...","startAt":"YYYY-MM-DDTHH:mm","endAt":"","location":"","classIds":[],"studentIds":[]}`,
    `7. create_class: {"type":"create_class","name":"Grade 10"}`,
    `8. create_subject: {"type":"create_subject","name":"Physics","visibilityMode":"all","classIds":[],"studentIds":[]}`,
    `9. create_note: {"type":"create_note","title":"...","bodyHtml":"<p>Formatted note with <b>bold</b>, <i>italic</i>, <u>underline</u>, <ul><li>lists</li></ul></p>","noteColor":"default|gold|blue|mint|rose","pinned":false}`,
    ``,
    `Rules: Always use real IDs from the live school data above. Default create_quiz to isPrivate:true unless the teacher explicitly asks to publish immediately. Never pretend an action already ran — tell the teacher to click Approve on the action card. For send_announcement and create_note, make great use of rich formatting: use <h2>/<h3> section headings, <b> for key dates/times/deadlines, <ul>/<ol> bullet/numbered lists for multiple items, <blockquote> for important callouts, and <a href="https://..."> for links.`
  ].join("\n");
}

export function parseAiActions(rawText) {
  const actions = [];
  const cleanText = String(rawText || "").replace(/```action\s*([\s\S]*?)```/gi, (_, jsonBody) => {
    try {
      const parsed = JSON.parse(jsonBody.trim());
      if (parsed && typeof parsed === "object" && parsed.type) {
        actions.push({ id: uid(), status: "pending", statusNote: "", payload: parsed });
        return "";
      }
    } catch {}
    return _;
  }).trim();
  return { cleanText, actions };
}

export function describeAction(action, context) {
  const p = action?.payload || {};
  const className = (id) => id === "__all__" ? "All students" : (context.classes.find((c) => c.id === id)?.name || id);
  const subjectName = (id) => context.subjects.find((s) => s.id === id)?.name || id;
  const catName = (id) => context.categories.find((c) => c.id === id)?.name || id;
  const studentName = (id) => context.students.find((s) => s.id === id)?.name || id;

  switch (p.type) {
    case "send_announcement":
      return {
        icon: "📢",
        title: `Send Announcement: ${p.title || "Untitled"}`,
        lines: [
          p.isEveryone ? "Audience: Everyone" : `Classes: ${(p.classIds || []).map(className).join(", ") || "None"}`,
          String(p.messageHtml ? p.messageHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : (p.message || "")).slice(0, 140)
        ]
      };
    case "create_quiz":
      return {
        icon: "📝",
        title: `${p.isPrivate === false ? "Publish Quiz" : "Save Private Quiz"}: ${p.title || "Untitled"}`,
        lines: [
          `${subjectName(p.subjectId)} → ${catName(p.categoryId)}`,
          `${Array.isArray(p.questions) ? p.questions.length : 0} questions · ${p.isPrivate === false ? "Live for students" : "🔒 Private (hidden from students)"}`
        ]
      };
    case "create_grade_category":
      return {
        icon: "📊",
        title: `Create Subcategory: ${p.name || "Untitled"}`,
        lines: [`Subject: ${subjectName(p.subjectId)} · Max score: ${p.maxScore || 100}`]
      };
    case "set_grade":
      return {
        icon: "✅",
        title: `Set Grade: ${studentName(p.studentId)}`,
        lines: [`${catName(p.categoryId)} · ${p.status === "done" ? `Score: ${p.score}` : "Not done"}`]
      };
    case "create_calendar_entry":
      return {
        icon: "🗓️",
        title: `Add Calendar Day: ${p.title || "Untitled"}`,
        lines: [`Date (ICT): ${p.date} · ${p.label || "Class"} · ${className(p.classId || "__all__")}`]
      };
    case "create_event":
      return {
        icon: "📅",
        title: `Create Event: ${p.title || "Untitled"}`,
        lines: [`Starts: ${p.startAt || "TBD"}${p.location ? ` · ${p.location}` : ""}`]
      };
    case "create_class":
      return { icon: "🏫", title: `Create Class: ${p.name || "Untitled"}`, lines: ["Adds a new class/grade"] };
    case "create_subject":
      return { icon: "📚", title: `Create Subject: ${p.name || "Untitled"}`, lines: ["Adds a new subject"] };
    case "create_note":
      return {
        icon: "📓",
        title: `Create Note: ${p.title || "Untitled"}`,
        lines: [String(p.bodyHtml || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140) || "Formatted note"]
      };
    default:
      return { icon: "⚡", title: `Action: ${p.type || "Unknown"}`, lines: [] };
  }
}

async function writeActivity(db, firestoreApi, auth, profile, action, targetId, targetName) {
  try {
    const { addDoc, collection, serverTimestamp } = firestoreApi;
    await addDoc(collection(db, "activityLogs"), {
      action,
      targetId: String(targetId || ""),
      targetName: String(targetName || ""),
      actorId: auth.currentUser.uid,
      actorName: profile?.name || profile?.username || "Staff",
      actorRole: profile?.role || "admin",
      createdAt: serverTimestamp()
    });
  } catch {}
}

export async function executeApprovedAction(action, { db, auth, profile, firestoreApi, context }) {
  const p = action?.payload || {};
  const { addDoc, setDoc, doc, collection, serverTimestamp, Timestamp } = firestoreApi;
  if (!auth?.currentUser?.uid) throw new Error("You must be signed in.");

  if (p.type === "send_announcement") {
    const title = String(p.title || "").trim();
    const rawHtml = String(p.messageHtml || "").trim();
    const fallbackText = String(p.message || "").trim();
    const messageHtml = rawHtml
      ? sanitizeFormattingHtml(rawHtml)
      : (fallbackText ? `<p>${escapeHtml(fallbackText).replaceAll("\n", "<br>")}</p>` : "");
    const message = plainTextFromHtml(messageHtml) || fallbackText;
    if (!title || !message) throw new Error("Announcement needs a title and message.");
    const classIds = Array.isArray(p.classIds) ? p.classIds : [];
    const studentIds = Array.isArray(p.studentIds) ? p.studentIds : [];
    const isEveryone = p.isEveryone === true || (!classIds.length && !studentIds.length);
    const recipientIds = isEveryone
      ? context.students.map((s) => s.id)
      : [...new Set([...context.students.filter((s) => classIds.includes(s.classId)).map((s) => s.id), ...studentIds])];
    const ref = await addDoc(collection(db, "announcements"), {
      title,
      message,
      messageHtml,
      images: [],
      audience: isEveryone ? "everyone" : "targeted",
      isEveryone,
      classIds,
      classNames: isEveryone ? ["Everyone"] : classIds.map((id) => context.classes.find((c) => c.id === id)?.name || id),
      studentIds,
      studentNames: studentIds.map((id) => context.students.find((s) => s.id === id)?.name || "Student"),
      recipientIds,
      status: "published",
      publishAt: serverTimestamp(),
      createdBy: auth.currentUser.uid,
      createdByName: profile?.name || profile?.username || "Staff",
      createdByRole: profile?.role || "admin",
      hideAuthorName: false,
      pinned: p.pinned === true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    await writeActivity(db, firestoreApi, auth, profile, "AI Published announcement", ref.id, title);
    return `Announcement "${title}" sent to ${recipientIds.length} student(s).`;
  }

  if (p.type === "create_quiz") {
    const title = String(p.title || "").trim();
    const rawQuestions = Array.isArray(p.questions) ? p.questions : [];
    if (!title || !rawQuestions.length) throw new Error("Quiz needs a title and at least one question.");
    const curriculumClass = context.classes.find((c) => c.id === p.curriculumClassId) || context.classes[0];
    const subject = context.subjects.find((s) => s.id === p.subjectId);
    const category = context.categories.find((c) => c.id === p.categoryId);
    if (!curriculumClass || !subject || !category) throw new Error("Valid class, subject, and subcategory IDs are required.");

    const classIds = Array.isArray(p.classIds) && p.classIds.length ? p.classIds : [curriculumClass.id];
    const studentIds = Array.isArray(p.studentIds) ? p.studentIds : [];
    const recipientIdsAll = [...new Set([
      ...context.students.filter((s) => classIds.includes(s.classId)).map((s) => s.id),
      ...studentIds
    ])];
    const isPrivate = p.isPrivate !== false;
    const answerNotesMap = {};
    const safeQuestions = rawQuestions.map((q, idx) => {
      const qid = uid();
      const type = ["choice", "truefalse", "text"].includes(q.type) ? q.type : "text";
      if (q.answerNote) answerNotesMap[qid] = String(q.answerNote).trim();
      return {
        id: qid,
        number: idx + 1,
        type,
        text: String(q.text || `Question ${idx + 1}`).trim(),
        points: Math.max(0.5, Number(q.points || 1)),
        options: type === "choice" ? (Array.isArray(q.options) ? q.options.filter(Boolean) : ["Option A", "Option B"]) : (type === "truefalse" ? ["True", "False"] : []),
        imageUrl: "",
        allowDraw: type === "text" && q.allowDraw === true
      };
    });
    const totalPoints = safeQuestions.reduce((sum, q) => sum + q.points, 0);
    const quizRef = await addDoc(collection(db, "quizzes"), {
      title,
      curriculumClassId: curriculumClass.id,
      curriculumClassName: curriculumClass.name || "Grade",
      subjectId: subject.id,
      subjectName: subject.name || "Subject",
      categoryId: category.id,
      categoryName: category.name || "Category",
      instructions: String(p.instructions || "").trim(),
      allowRetakes: p.allowRetakes !== false,
      ttsEnabled: p.ttsEnabled !== false,
      timeLimitMinutes: Math.max(0, Number(p.timeLimitMinutes || 0)),
      questions: safeQuestions,
      questionCount: safeQuestions.length,
      totalPoints,
      classIds,
      classNames: classIds.map((id) => context.classes.find((c) => c.id === id)?.name || id),
      isPrivate,
      savedRecipientIds: recipientIdsAll,
      recipientIds: isPrivate ? [] : recipientIdsAll,
      recipientNames: recipientIdsAll.map((id) => context.students.find((s) => s.id === id)?.name || "Student"),
      createdBy: auth.currentUser.uid,
      createdByName: profile?.name || profile?.username || "Staff",
      createdAt: serverTimestamp()
    });
    if (Object.keys(answerNotesMap).length > 0) {
      await addDoc(collection(db, "savelists"), {
        ownerId: auth.currentUser.uid,
        ownerName: profile?.name || profile?.username || "Staff",
        ownerRole: profile?.role || "admin",
        ownerClassId: "",
        ownerClassName: "",
        title: `${QUIZ_KEY_PREFIX}${quizRef.id}`,
        bodyHtml: JSON.stringify(answerNotesMap),
        images: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    }
    await writeActivity(db, firestoreApi, auth, profile, isPrivate ? "AI Saved private quiz" : "AI Published quiz", quizRef.id, title);
    return `${isPrivate ? "Private quiz" : "Quiz"} "${title}" created (${safeQuestions.length} questions).`;
  }

  if (p.type === "create_grade_category") {
    const name = String(p.name || "").trim();
    const subject = context.subjects.find((s) => s.id === p.subjectId);
    if (!name || !subject) throw new Error("Subcategory needs a valid subject and name.");
    const ref = await addDoc(collection(db, "categories"), {
      subjectId: subject.id,
      name,
      maxScore: Math.max(1, Number(p.maxScore || 100)),
      visibilityMode: p.visibilityMode === "selected" ? "selected" : "inherit",
      classIds: Array.isArray(p.classIds) ? p.classIds : [],
      studentIds: Array.isArray(p.studentIds) ? p.studentIds : [],
      links: Array.isArray(p.links) ? p.links : [],
      createdAt: serverTimestamp()
    });
    cachedAt = 0;
    return `Subcategory "${name}" added to ${subject.name}.`;
  }

  if (p.type === "set_grade") {
    const student = context.students.find((s) => s.id === p.studentId);
    const category = context.categories.find((c) => c.id === p.categoryId);
    if (!student || !category) throw new Error("Valid student and subcategory IDs are required.");
    const status = p.status === "not_done" ? "not_done" : "done";
    const score = status === "done" ? Number(p.score) : null;
    if (status === "done" && (!Number.isFinite(score) || score < 0 || score > Number(category.maxScore || 100))) {
      throw new Error(`Score must be between 0 and ${category.maxScore || 100}.`);
    }
    await setDoc(doc(db, "grades", `${student.id}_${category.id}`), {
      studentId: student.id,
      categoryId: category.id,
      status,
      score,
      updatedAt: serverTimestamp()
    }, { merge: true });
    return `Grade saved for ${student.name || student.username} in ${category.name}.`;
  }

  if (p.type === "create_calendar_entry") {
    const title = String(p.title || "").trim();
    const date = String(p.date || "").trim();
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Calendar item needs a title and YYYY-MM-DD date.");
    const classId = p.classId || "__all__";
    const isEveryone = classId === "__all__";
    const isSchoolEvent = p.isSchoolEvent === true || !p.subjectId;
    await addDoc(collection(db, "classCalendar"), {
      date,
      title,
      label: p.label || (isSchoolEvent ? "School event" : "Class"),
      timeZone: "Asia/Bangkok",
      isEveryone,
      classId,
      className: isEveryone ? "All students" : (context.classes.find((c) => c.id === classId)?.name || "Class"),
      subjectId: isSchoolEvent ? "__school_event__" : p.subjectId,
      subjectName: isSchoolEvent ? "School event" : (context.subjects.find((s) => s.id === p.subjectId)?.name || "Subject"),
      categoryId: isSchoolEvent ? "__no_subject__" : (p.categoryId || "__no_subject__"),
      categoryName: isSchoolEvent ? "No subject" : (context.categories.find((c) => c.id === p.categoryId)?.name || "Subcategory"),
      note: String(p.note || "").trim(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: auth.currentUser.uid,
      createdByName: profile?.name || profile?.username || "Staff",
      updatedBy: auth.currentUser.uid,
      updatedByName: profile?.name || profile?.username || "Staff"
    });
    return `Calendar item "${title}" added for ${date}.`;
  }

  if (p.type === "create_event") {
    const title = String(p.title || "").trim();
    const start = new Date(p.startAt);
    if (!title || Number.isNaN(start.getTime())) throw new Error("Event needs a title and valid start date/time.");
    const classIds = Array.isArray(p.classIds) ? p.classIds : [];
    const studentIds = Array.isArray(p.studentIds) ? p.studentIds : [];
    const recipientIds = [...new Set([
      ...context.students.filter((s) => classIds.includes(s.classId)).map((s) => s.id),
      ...studentIds
    ])];
    await addDoc(collection(db, "events"), {
      title,
      description: String(p.description || "").trim(),
      startAt: Timestamp.fromDate(start),
      endAt: p.endAt ? Timestamp.fromDate(new Date(p.endAt)) : null,
      location: String(p.location || "").trim(),
      image: "",
      targetClassIds: classIds,
      targetStudentIds: studentIds,
      recipientIds: recipientIds.length ? recipientIds : context.students.map((s) => s.id),
      targetSummary: classIds.length ? classIds.map((id) => context.classes.find((c) => c.id === id)?.name || id).join(", ") : "Everyone",
      createdBy: auth.currentUser.uid,
      createdByName: profile?.name || profile?.username || "Staff",
      createdAt: serverTimestamp()
    });
    return `Event "${title}" created.`;
  }

  if (p.type === "create_class") {
    const name = String(p.name || "").trim();
    if (!name) throw new Error("Class name is required.");
    await addDoc(collection(db, "classes"), { name, createdAt: serverTimestamp() });
    cachedAt = 0;
    return `Class "${name}" created.`;
  }

  if (p.type === "create_subject") {
    const name = String(p.name || "").trim();
    if (!name) throw new Error("Subject name is required.");
    await addDoc(collection(db, "subjects"), {
      name,
      visibilityMode: p.visibilityMode === "selected" ? "selected" : "all",
      classIds: Array.isArray(p.classIds) ? p.classIds : [],
      studentIds: Array.isArray(p.studentIds) ? p.studentIds : [],
      createdAt: serverTimestamp()
    });
    cachedAt = 0;
    return `Subject "${name}" created.`;
  }

  if (p.type === "create_note") {
    const title = String(p.title || "").trim() || "Untitled note";
    const cleanHtml = sanitizeFormattingHtml(p.bodyHtml || "");
    const metaTag = `<!--note-meta:${JSON.stringify({
      color: p.noteColor || "default",
      pinned: Boolean(p.pinned),
      paper: "dark"
    })}-->`;
    await addDoc(collection(db, "savelists"), {
      ownerId: auth.currentUser.uid,
      ownerName: profile?.name || profile?.username || "Staff",
      ownerRole: profile?.role || "admin",
      ownerClassId: profile?.classId || "",
      ownerClassName: profile?.className || "",
      title,
      bodyHtml: `${metaTag}${cleanHtml}`,
      images: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    return `Note "${title}" created.`;
  }

  throw new Error(`Unsupported action type: ${p.type}`);
}

export function renderActionPreviewHtml(action, context) {
  const p = action?.payload || {};
  const className = (id) => id === "__all__" ? "All students" : (context.classes.find((c) => c.id === id)?.name || id);
  const subjectName = (id) => context.subjects.find((s) => s.id === id)?.name || id;
  const catName = (id) => context.categories.find((c) => c.id === id)?.name || id;
  const studentName = (id) => context.students.find((s) => s.id === id)?.name || id;

  if (p.type === "send_announcement") {
    const html = p.messageHtml
      ? sanitizeFormattingHtml(p.messageHtml)
      : `<p>${escapeHtml(p.message || "").replaceAll("\n", "<br>")}</p>`;
    const audience = p.isEveryone
      ? "Everyone"
      : `${(p.classIds || []).map(className).join(", ") || "Selected students"}`;
    return `
      <div class="teacher-ai-preview-meta"><strong>Audience:</strong> ${escapeHtml(audience)}${p.pinned ? " · 📌 Pinned" : ""}</div>
      <div class="teacher-ai-preview-title">${escapeHtml(p.title || "Untitled announcement")}</div>
      <div class="teacher-ai-preview-content">${html || "<em>No message</em>"}</div>
    `;
  }

  if (p.type === "create_quiz") {
    const qs = Array.isArray(p.questions) ? p.questions : [];
    const qsHtml = qs.map((q, i) => `
      <div class="teacher-ai-preview-q">
        <div><strong>Q${i + 1}</strong> (${escapeHtml(q.type || "text")} · ${Number(q.points || 1)} pt${Number(q.points || 1) === 1 ? "" : "s"}${q.allowDraw ? " · 🎨 Allow Draw" : ""})</div>
        <div>${escapeHtml(q.text || "")}</div>
        ${Array.isArray(q.options) && q.options.length ? `<div class="teacher-ai-preview-meta">Choices: ${q.options.map(escapeHtml).join(" · ")}</div>` : ""}
        ${q.answerNote ? `<div class="teacher-ai-preview-note">🔑 Teacher note: ${escapeHtml(q.answerNote)}</div>` : ""}
      </div>
    `).join("");
    return `
      <div class="teacher-ai-preview-meta">${escapeHtml(subjectName(p.subjectId))} → ${escapeHtml(catName(p.categoryId))} · ${p.isPrivate === false ? "Live" : "🔒 Private"}${p.timeLimitMinutes ? ` · ⏱ ${p.timeLimitMinutes}m` : ""}</div>
      <div class="teacher-ai-preview-title">${escapeHtml(p.title || "Untitled quiz")}</div>
      ${p.instructions ? `<div class="teacher-ai-preview-meta">${escapeHtml(p.instructions)}</div>` : ""}
      ${qsHtml || "<em>No questions</em>"}
    `;
  }

  if (p.type === "create_note") {
    const html = sanitizeFormattingHtml(p.bodyHtml || "");
    return `
      <div class="teacher-ai-preview-meta">Color: ${escapeHtml(p.noteColor || "default")}${p.pinned ? " · 📌 Pinned" : ""}</div>
      <div class="teacher-ai-preview-title">${escapeHtml(p.title || "Untitled note")}</div>
      <div class="teacher-ai-preview-content">${html || "<em>Empty note</em>"}</div>
    `;
  }

  if (p.type === "create_grade_category") {
    const linksHtml = Array.isArray(p.links) && p.links.length
      ? `<div class="teacher-ai-preview-meta">Links: ${p.links.map((l) => `<a href="${escapeHtml(l.url || "#")}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label || l.url)}</a>`).join(", ")}</div>`
      : "";
    return `
      <div class="teacher-ai-preview-title">${escapeHtml(p.name || "Untitled subcategory")}</div>
      <div class="teacher-ai-preview-meta">Subject: ${escapeHtml(subjectName(p.subjectId))} · Max score: ${escapeHtml(p.maxScore || 100)}</div>
      ${linksHtml}
    `;
  }

  if (p.type === "set_grade") {
    return `
      <div class="teacher-ai-preview-title">${escapeHtml(studentName(p.studentId))}</div>
      <div class="teacher-ai-preview-meta">${escapeHtml(catName(p.categoryId))} · ${p.status === "done" ? `Score: ${escapeHtml(p.score)}` : "Not done"}</div>
    `;
  }

  if (p.type === "create_calendar_entry") {
    return `
      <div class="teacher-ai-preview-title">${escapeHtml(p.title || "Untitled")}</div>
      <div class="teacher-ai-preview-meta">ICT Date: ${escapeHtml(p.date || "")} · ${escapeHtml(p.label || "Class")} · ${escapeHtml(className(p.classId || "__all__"))}</div>
      ${p.note ? `<div class="teacher-ai-preview-content"><p>${escapeHtml(p.note)}</p></div>` : ""}
    `;
  }

  return `<pre style="white-space:pre-wrap;font-size:.76rem;color:#c6d1ff;">${escapeHtml(JSON.stringify(p, null, 2))}</pre>`;
}
