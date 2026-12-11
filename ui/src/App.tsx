import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Route, Routes } from "react-router";

import { api, LOCKED_EVENT, type AuthSession } from "./api";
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
import { Pairing } from "./phone/Pairing";
import { PhoneApp } from "./phone/PhoneApp";
import { Settings } from "./screens/Settings";
import { Inbox } from "./shell/Inbox";
import { Shell } from "./shell/Shell";
import { SkillsPage } from "./skills/SkillsPage";
import { Learned } from "./x/Learned";
import { Performance } from "./x/Performance";
import { Autopilot } from "./x/Autopilot";
import { Replies } from "./x/Replies";
import { XLayout } from "./x/XLayout";
import { XQueue } from "./x/XQueue";
import { XStream } from "./x/XStream";

const SESSION_KEY = ["auth-session"];

/** The laptop gets the whole app. A phone on the tunnel gets the pairing page, then the phone app. */
export function App() {
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: SESSION_KEY, queryFn: api.authSession, staleTime: Infinity, retry: 1 });

  useEffect(() => {
    // Any request answered "not signed in" puts the pairing page back.
    const lock = () => queryClient.setQueryData<AuthSession>(SESSION_KEY, { remote: true, authed: false });
    window.addEventListener(LOCKED_EVENT, lock);
    return () => window.removeEventListener(LOCKED_EVENT, lock);
  }, [queryClient]);

  if (session.isPending) return <p className="phone-connecting quiet">Connecting…</p>;
  if (session.data?.remote) {
    return session.data.authed ? <PhoneApp /> : <Pairing onPaired={() => void session.refetch()} />;
  }
  return <Laptop />;
}

function Laptop() {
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
          <Route path="autopilot" element={<Autopilot />} />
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
        <Route path="*" element={<NewChat />} />
      </Route>
    </Routes>
  );
}
