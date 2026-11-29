# Superstar School Portal

A zero-build, static multi-page web application (MPA) built with vanilla HTML, CSS, and ES modules backed by **Firebase Authentication** and **Cloud Firestore** (Firebase Web SDK v12.15.0).

## Roles & Access
- **`student`**: Views personal dashboard, grades, announcements, events, ICT class calendar, attendance, quizzes, messages, notifications, profile, quiz points leaderboard, and personal SaveList.
- **`admin`** *(staff)*: Manages classes, subjects, grade categories, grades, quizzes, attendance, announcements, messages, and views Student Reports, Class Reports, and Student Accounts.
- **`co-owner`** & **`owner`** *(management)*: All staff capabilities plus Activity Log, Student Access (read-only student data inspector), Owner Controls (WIP maintenance mode, default attendance percentage, staff account creation), and custom school notifications. Only `owner` can create `co-owner` accounts.

## Thailand 4.00 Grading Scale & Time Zone
All gradebooks, dashboards, student access views, student reports, and class reports use the **Thailand 8-tier 4.00 grading scale** defined centrally in [`school-utils.js`](./school-utils.js):

| Percentage | Letter Grade | Thai Grade | GPA Points | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| 80–100 | A | 4 | 4.00 | Excellent |
| 75–79.99 | B+ | 3.5 | 3.50 | Very Good |
| 70–74.99 | B | 3 | 3.00 | Good |
| 65–69.99 | C+ | 2.5 | 2.50 | Fairly Good |
| 60–64.99 | C | 2 | 2.00 | Fair |
| 55–59.99 | D+ | 1.5 | 1.50 | Passable |
| 50–54.99 | D | 1 | 1.00 | Pass |
| Below 50 | F | 0 | 0.00 | Fail |

Dates for attendance and the class calendar use **ICT (`Asia/Bangkok`, UTC+7)**.

## Project Structure

### Shared Modules & Assets
- `firebase-init.js`: Single Firebase app/auth/firestore initialization (`app`, `auth`, `db`, `createSecondaryApp`, `deleteApp`).
- `school-utils.js`: Shared Thailand grading scale (`scoreToGrade`, `scoreToGpa`), audience visibility helpers, attendance point calculation, HTML escaping, and ICT date utilities.
- `school-shell.js` & `school-shell.css`: Shared sidebar navigation, navigation search, auth/profile listener, WIP maintenance enforcement, notification badge polling/caching, and account-scoped `localStorage` form drafts (`window.DonutDrafts`).
- `notification-center.js`: Notification aggregation and local read-state tracking.
- `favicon.png`, `star-logo.png`: Brand icons.

### Pages
- **Entry & Maintenance**: `index.html`, `dashboard.html`, `maintenance.html`
- **Academics**: `grades.html`, `quiz.html`, `attendance.html`, `calendar.html`
- **Communication & Personal**: `announcements.html`, `events.html`, `messages.html`, `notifications.html`, `profile.html`, `savelists.html`
- **Reports & Rankings**: `leaderboard.html`, `student-report.html`, `class-report.html`
- **Administration**: `accounts.html`, `owner.html`, `student-access.html`, `activity.html`

## Firestore Collections
The client interacts with the following Cloud Firestore collections:
`users`, `classes`, `subjects`, `categories`, `grades`, `quizzes`, `quizAttempts`, `announcements` *(also stores custom notices with `kind: "notification"`)*, `messages`, `events`, `classCalendar`, `attendance`, `attendanceSettings`, `savelists`, `activityLogs`, and `settings` (`settings/site`).

Ensure your Firestore Security Rules in the Firebase Console match the role-based access expectations for these collections.

## Running Locally
Because the pages load local ES modules (`./firebase-init.js`, `./school-utils.js`, `./school-shell.js`), serve the folder over HTTP rather than opening HTML files with `file://`:

```sh
python3 -m http.server 8000
```

Then open `http://localhost:8000/index.html`.
