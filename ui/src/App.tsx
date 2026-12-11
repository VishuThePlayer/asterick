import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";

import { ChatPage, NewChat } from "./chat/ChatPage";
import { JobsLayout } from "./jobs/JobsLayout";
import { JobsLearned } from "./jobs/JobsLearned";
import { JobsPage } from "./jobs/JobsPage";
import { ProfilePage } from "./jobs/ProfilePage";
import { QueuePage } from "./jobs/QueuePage";
import { RunsPage } from "./jobs/RunsPage";
import { StreamPage } from "./jobs/StreamPage";
import { TrackerPage } from "./jobs/TrackerPage";
import { ProjectsPage } from "./projects/ProjectsPage";
import { Settings } from "./screens/Settings";
import { Inbox } from "./shell/Inbox";
import { Shell } from "./shell/Shell";
import { SkillsPage } from "./skills/SkillsPage";
import { Learned } from "./x/Learned";
import { Performance } from "./x/Performance";
import { Replies } from "./x/Replies";
import { XLayout } from "./x/XLayout";
import { XQueue } from "./x/XQueue";
import { XStream } from "./x/XStream";

// A reference page for the design system; reachable by URL, not linked from anywhere.
const DevUi = lazy(() => import("./dev/DevUi"));

export function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<NewChat />} />
        <Route path="c/:id" element={<ChatPage />} />
        <Route path="inbox" element={<Inbox />} />
        <Route path="x" element={<XLayout />}>
          <Route index element={<XStream />} />
          <Route path="queue" element={<XQueue />} />
          <Route path="replies" element={<Replies />} />
          <Route path="performance" element={<Performance />} />
          <Route path="learned" element={<Learned />} />
        </Route>
        <Route path="jobs" element={<JobsLayout />}>
          <Route index element={<StreamPage />} />
          <Route path="queue" element={<QueuePage />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="tracker" element={<TrackerPage />} />
          <Route path="runs" element={<RunsPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="learned" element={<JobsLearned />} />
        </Route>
        <Route path="skills" element={<SkillsPage />} />
        <Route path="projects" element={<ProjectsPage />} />
        <Route path="settings" element={<Settings />} />
        <Route path="dev/ui" element={<Suspense fallback={null}><DevUi /></Suspense>} />
        <Route path="*" element={<NewChat />} />
      </Route>
    </Routes>
  );
}
