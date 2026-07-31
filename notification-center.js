import {
  collection,
  getDocs,
  query,
  where
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";

const READ_KEY_PREFIX = "superstar.notificationReads";

function snapshotToArray(snapshot) {
  return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
}

export function timestampMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  if (typeof value === "number") return value;
  return 0;
}

function publishedAnnouncement(item) {
  if (item.kind === "notification") return false;
  const status = item.status || "published";
  if (status === "draft") return false;
  const publishTime = timestampMillis(item.publishAt || item.createdAt);
  return status === "published" || (status === "scheduled" && (!publishTime || publishTime <= Date.now()));
}

function isStaff(role) {
  return ["admin", "co-owner", "owner"].includes(String(role || "").toLowerCase());
}

function manualNotification(item) {
  return {
    id: `custom:${item.id}`,
    type: "Notice",
    title: item.title || "School notification",
    meta: item.message || "New school notification",
    time: item.createdAt,
    href: "./notifications.html",
    custom: true
  };
}

export async function loadNotificationItems(db, profile) {
  if (!db || !profile?.id) return [];
  let items = [];

  if (isStaff(profile.role)) {
    const [attemptsSnap, announcementsSnap, attendanceSnap] = await Promise.all([
      getDocs(collection(db, "quizAttempts")),
      getDocs(collection(db, "announcements")),
      getDocs(collection(db, "attendance"))
    ]);

    snapshotToArray(attemptsSnap).forEach((attempt) => {
      if (attempt.status === "submitted") {
        items.push({
          id: `attempt:${attempt.id}:${timestampMillis(attempt.submittedAt)}`,
          type: "Quiz",
          title: `Grade needed: ${attempt.quizTitle || "Quiz"}`,
          meta: `${attempt.studentName || "Student"} submitted this quiz`,
          time: attempt.submittedAt,
          href: "./quiz.html"
        });
      }
      if (attempt.status === "force_retake" || attempt.forcedRetake === true) {
        items.push({
          id: `retake:${attempt.id}:${timestampMillis(attempt.forcedAt)}`,
          type: "Retake",
          title: `Forced retake: ${attempt.quizTitle || "Quiz"}`,
          meta: `${attempt.studentName || "Student"} must retake this quiz`,
          time: attempt.forcedAt,
          href: "./quiz.html"
        });
      }
    });

    snapshotToArray(announcementsSnap).forEach((announcement) => {
      if (announcement.kind === "notification") {
        if (Array.isArray(announcement.recipientIds) && announcement.recipientIds.includes(profile.id)) {
          items.push(manualNotification(announcement));
        }
        return;
      }
      if (announcement.status === "draft") {
        items.push({
          id: `announcement-draft:${announcement.id}`,
          type: "Draft",
          title: announcement.title || "Draft announcement",
          meta: "Announcement draft needs publishing or scheduling",
          time: announcement.updatedAt || announcement.createdAt,
          href: "./announcements.html"
        });
      }
      if (announcement.status === "scheduled") {
        items.push({
          id: `announcement-scheduled:${announcement.id}:${timestampMillis(announcement.publishAt)}`,
          type: "Scheduled",
          title: announcement.title || "Scheduled announcement",
          meta: "Announcement is scheduled to publish",
          time: announcement.publishAt,
          href: "./announcements.html"
        });
      }
    });

    snapshotToArray(attendanceSnap)
      .filter((record) => !record.classId || !record.subjectId || !record.categoryId)
      .forEach((record) => {
        const missing = [
          !record.classId ? "grade" : "",
          !record.subjectId ? "subject" : "",
          !record.categoryId ? "subcategory" : ""
        ].filter(Boolean);
        items.push({
          id: `attendance-action:${record.id}`,
          type: "Action",
          title: "Old attendance needs action",
          meta: `${record.studentName || "Student"} on ${record.date || "an old date"} is missing ${missing.join(", ")}. Open Attendance and assign the required curriculum.`,
          time: record.updatedAt,
          href: "./attendance.html"
        });
      });

  } else {
    const [quizzesSnap, attemptsSnap, announcementsSnap, eventsSnap] = await Promise.all([
      getDocs(query(collection(db, "quizzes"), where("recipientIds", "array-contains", profile.id))),
      getDocs(query(collection(db, "quizAttempts"), where("studentId", "==", profile.id))),
      getDocs(query(collection(db, "announcements"), where("recipientIds", "array-contains", profile.id))),
      getDocs(query(collection(db, "events"), where("recipientIds", "array-contains", profile.id)))
    ]);
    const attempts = snapshotToArray(attemptsSnap);
    const activeAttempts = attempts.filter((attempt) => attempt.status !== "force_retake" && attempt.forcedRetake !== true);

    snapshotToArray(quizzesSnap).forEach((quiz) => {
      const submitted = activeAttempts.some((attempt) => attempt.quizId === quiz.id);
      if (quiz.allowRetakes !== false || !submitted) {
        items.push({
          id: `quiz:${quiz.id}`,
          type: "Quiz",
          title: quiz.title || "Quiz available",
          meta: `${quiz.subjectName || "Subject"} - ${quiz.totalPoints || 0} points`,
          time: quiz.createdAt,
          href: "./quiz.html"
        });
      }
    });

    attempts.forEach((attempt) => {
      if (attempt.status === "graded") {
        items.push({
          id: `result:${attempt.id}:${timestampMillis(attempt.gradedAt)}`,
          type: "Result",
          title: `Quiz graded: ${attempt.quizTitle || "Quiz"}`,
          meta: `Score ${Number(attempt.score || 0).toFixed(1)} / ${Number(attempt.maxPoints || 0).toFixed(1)}`,
          time: attempt.gradedAt,
          href: "./quiz.html"
        });
      }
      if (attempt.status === "force_retake" || attempt.forcedRetake === true) {
        items.push({
          id: `retake:${attempt.id}:${timestampMillis(attempt.forcedAt)}`,
          type: "Retake",
          title: `Retake required: ${attempt.quizTitle || "Quiz"}`,
          meta: "The quiz is available again",
          time: attempt.forcedAt,
          href: "./quiz.html"
        });
      }
    });

    snapshotToArray(announcementsSnap).forEach((announcement) => {
      if (announcement.kind === "notification") {
        items.push(manualNotification(announcement));
        return;
      }
      if (publishedAnnouncement(announcement)) {
        items.push({
          id: `announcement:${announcement.id}:${timestampMillis(announcement.publishAt || announcement.createdAt)}`,
          type: "Announcement",
          title: announcement.title || "Announcement",
          meta: "New school announcement",
          time: announcement.publishAt || announcement.createdAt,
          href: "./announcements.html"
        });
      }
    });

    snapshotToArray(eventsSnap).forEach((event) => items.push({
      id: `event:${event.id}`,
      type: "Event",
      title: event.title || "School event",
      meta: event.location || "School event",
      time: event.startAt || event.createdAt,
      href: "./events.html"
    }));

  }

  return items.sort((a, b) => timestampMillis(b.time) - timestampMillis(a.time));
}

export function readNotificationIds(userId) {
  if (!userId) return new Set();
  try {
    const values = JSON.parse(localStorage.getItem(`${READ_KEY_PREFIX}.${userId}`) || "[]");
    return new Set(Array.isArray(values) ? values.filter((value) => typeof value === "string") : []);
  } catch {
    return new Set();
  }
}

function saveReadIds(userId, ids) {
  const values = [...ids].slice(-1000);
  localStorage.setItem(`${READ_KEY_PREFIX}.${userId}`, JSON.stringify(values));
  window.dispatchEvent(new CustomEvent("superstar-notifications-changed"));
}

export function markNotificationRead(userId, notificationId) {
  if (!userId || !notificationId) return;
  const ids = readNotificationIds(userId);
  ids.add(notificationId);
  saveReadIds(userId, ids);
}

export function markAllNotificationsRead(userId, items) {
  const ids = readNotificationIds(userId);
  items.forEach((item) => ids.add(item.id));
  saveReadIds(userId, ids);
}

export function unreadNotificationCount(userId, items) {
  const readIds = readNotificationIds(userId);
  return items.reduce((count, item) => count + (readIds.has(item.id) ? 0 : 1), 0);
}
