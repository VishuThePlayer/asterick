import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Navigate, Route, Routes } from "react-router";

import { api, LOCKED_EVENT, type AuthSession } from "./api";
import { ChatPage, NewChat } from "./chat/ChatPage";
import { JobsLayout } from "./jobs/JobsLayout";
import { JobsPage } from "./jobs/JobsPage";
import { ProfilePage } from "./jobs/ProfilePage";
import { QueuePage } from "./jobs/QueuePage";
import { RunsPage } from "./jobs/RunsPage";
import { TrackerPage } from "./jobs/TrackerPage";
import { ProjectsPage } from "./projects/ProjectsPage";
import { Pairing } from "./phone/Pairing";
import { PhoneApp } from "./phone/PhoneApp";
import { Settings } from "./screens/Settings";
import { ShotPage } from "./screens/ShotPage";
import { Shell } from "./shell/Shell";
import { SkillsPage } from "./skills/SkillsPage";
import { Automation } from "./x/Automation";
import { BuildInPublic } from "./x/BuildInPublic";
import { Setup } from "./x/Setup";
import { Suggestions } from "./x/Suggestions";
import { XLayout } from "./x/XLayout";
import { YourPosts } from "./x/YourPosts";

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
      <Route path="shot/:name" element={<ShotPage />} />
      <Route element={<Shell />}>
        <Route index element={<NewChat />} />
        <Route path="c/:id" element={<ChatPage />} />
        <Route path="inbox" element={<Navigate to="/jobs" replace />} />
        <Route path="x" element={<XLayout />}>
          <Route index element={<Suggestions />} />
          <Route path="build-in-public" element={<BuildInPublic />} />
          <Route path="automation" element={<Automation />} />
          <Route path="posts" element={<YourPosts />} />
          <Route path="setup" element={<Setup />} />
          <Route path="replies" element={<Navigate to="/x" replace />} />
          <Route path="drafts" element={<Navigate to="/x" replace />} />
          <Route path="queue" element={<Navigate to="/x" replace />} />
          <Route path="activity" element={<Navigate to="/x/automation" replace />} />
          <Route path="autopilot" element={<Navigate to="/x/automation" replace />} />
          <Route path="performance" element={<Navigate to="/x/posts" replace />} />
          <Route path="learned" element={<Navigate to="/x/setup" replace />} />
        </Route>
        <Route path="jobs" element={<JobsLayout />}>
          <Route index element={<QueuePage />} />
          <Route path="queue" element={<Navigate to="/jobs" replace />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="tracker" element={<TrackerPage />} />
          <Route path="runs" element={<RunsPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="learned" element={<Navigate to="/jobs" replace />} />
        </Route>
        <Route path="skills" element={<SkillsPage />} />
        <Route path="projects" element={<ProjectsPage />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<NewChat />} />
      </Route>
    </Routes>
  );
}
