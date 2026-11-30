export const ICT_TIME_ZONE = "Asia/Bangkok";

export const THAILAND_GRADE_SCALE = [
  { min: 80, letter: "A", thaiGrade: "4", points: 4.0, label: "Excellent" },
  { min: 75, letter: "B+", thaiGrade: "3.5", points: 3.5, label: "Very Good" },
  { min: 70, letter: "B", thaiGrade: "3", points: 3.0, label: "Good" },
  { min: 65, letter: "C+", thaiGrade: "2.5", points: 2.5, label: "Fairly Good" },
  { min: 60, letter: "C", thaiGrade: "2", points: 2.0, label: "Fair" },
  { min: 55, letter: "D+", thaiGrade: "1.5", points: 1.5, label: "Passable" },
  { min: 50, letter: "D", thaiGrade: "1", points: 1.0, label: "Pass" },
  { min: 0, letter: "F", thaiGrade: "0", points: 0.0, label: "Fail" }
];

export function scoreToGrade(percent) {
  const numeric = Number(percent);
  const value = Number.isFinite(numeric) ? numeric : 0;
  for (const tier of THAILAND_GRADE_SCALE) {
    if (value >= tier.min) {
      return {
        letter: tier.letter,
        thaiGrade: tier.thaiGrade,
        points: tier.points,
        label: tier.label
      };
    }
  }
  const fallback = THAILAND_GRADE_SCALE[THAILAND_GRADE_SCALE.length - 1];
  return {
    letter: fallback.letter,
    thaiGrade: fallback.thaiGrade,
    points: fallback.points,
    label: fallback.label
  };
}

export function scoreToGpa(percent) {
  return scoreToGrade(percent).points;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function normalizeIdArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

export function audienceMatchesStudent(item, student, defaultMode = "all") {
  if (!item || !student) return false;
  if (item.isEveryone === true || item.audience === "everyone") return true;

  const mode = item.visibilityMode || item.targetMode || item.audienceMode || defaultMode;
  if (mode === "all" || mode === "inherit") return true;

  if (["selected", "class", "classes", "student", "students"].includes(mode)) {
    const classMatch =
      normalizeIdArray(item.classIds).includes(student.classId) ||
      normalizeIdArray(item.targetClassIds).includes(student.classId) ||
      Boolean(item.classId && item.classId === student.classId);

    const studentMatch =
      normalizeIdArray(item.studentIds).includes(student.id) ||
      normalizeIdArray(item.targetStudentIds).includes(student.id) ||
      normalizeIdArray(item.targetIds).includes(student.id) ||
      normalizeIdArray(item.recipientIds).includes(student.id);

    return classMatch || studentMatch;
  }

  return true;
}

export function isSubjectVisibleToStudent(subject, student) {
  return audienceMatchesStudent(subject, student, "all");
}

export function isCategoryVisibleToStudent(category, subject, student) {
  return Boolean(
    category &&
      subject &&
      isSubjectVisibleToStudent(subject, student) &&
      audienceMatchesStudent(category, student, "inherit")
  );
}

export function isAttendanceCategory(category) {
  return (
    category?.isAttendanceCategory === true ||
    String(category?.name || "").trim().toLowerCase() === "attendance"
  );
}

export function isAttendanceRecord(record, attendanceCategoryIds = null) {
  return (
    record?.source === "attendance" ||
    Boolean(attendanceCategoryIds && record?.categoryId && attendanceCategoryIds.has(record.categoryId))
  );
}

export function filterNonAttendanceGrades(categories = [], grades = []) {
  const attendanceCategoryIds = new Set(
    categories.filter(isAttendanceCategory).map((category) => category.id)
  );
  return {
    categories: categories.filter((category) => !isAttendanceCategory(category)),
    grades: grades.filter((grade) => !isAttendanceRecord(grade, attendanceCategoryIds))
  };
}

export function calculateAttendancePoints(avg, category, weightPercent) {
  const safeAvg = Number.isFinite(Number(avg)) ? Number(avg) : 0;
  if (isAttendanceCategory(category)) {
    const rawMax = Number(category?.attendanceWeightPercent ?? category?.maxScore ?? weightPercent ?? 15);
    const max = Number.isFinite(rawMax) ? Math.max(0, rawMax) : 15;
    const points = Math.max(0, Math.min(max, safeAvg * max));
    return { max, points };
  }
  const rawMax = Number(category?.maxScore ?? 100);
  const max = Number.isFinite(rawMax) && rawMax >= 0 ? rawMax : 100;
  const rawWeight = Number(weightPercent);
  const weight = Number.isFinite(rawWeight) ? rawWeight : 100;
  const points = Math.max(0, Math.min(max, safeAvg * max * (weight / 100)));
  return { max, points };
}

export function timestampMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return 0;
}

export function ictToday(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ICT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

export function ictNowTime(date = new Date()) {
  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone: ICT_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
  return formatted.startsWith("24:") ? `00:${formatted.slice(3)}` : formatted;
}
