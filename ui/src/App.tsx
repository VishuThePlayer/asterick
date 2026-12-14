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
import { TrashPage } from "./screens/TrashPage";
import { ShotPage } from "./screens/ShotPage";
import { SESSION_KEY } from "./shell/authSession";
import { Booting } from "./shell/Booting";
import { RemoteBanner } from "./shell/RemoteBanner";
import { Shell } from "./shell/Shell";
import { SkillsPage } from "./skills/SkillsPage";
import { Posts } from "./x/Posts";
import { Setup } from "./x/Setup";
import { Today } from "./x/Today";
import { XLayout } from "./x/XLayout";

/**
 * The laptop gets the whole app. A phone on the tunnel gets the pairing page, then the phone app.
 * A show-mode session gets the whole app too, under a banner that says when it ends.
 */
export function App() {
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: SESSION_KEY, queryFn: api.authSession, staleTime: Infinity, retry: 1 });

  useEffect(() => {
    // Any request answered "not signed in" puts the pairing page back.
    const lock = () => queryClient.setQueryData<AuthSession>(SESSION_KEY, { remote: true, authed: false });
    window.addEventListener(LOCKED_EVENT, lock);
    return () => window.removeEventListener(LOCKED_EVENT, lock);
  }, [queryClient]);

  // Never a state without a control: the shell's outline while it connects, then a sentence and Try again (U4).
  if (session.isPending || (session.isError && !session.data)) {
    return <Booting error={session.isError ? session.error : null} retrying={session.isError && session.isFetching} onRetry={() => void session.refetch()} />;
  }
  if (session.data?.remote) {
    if (!session.data.authed) return <Pairing onPaired={() => void session.refetch()} />;
    if (session.data.kind === "show") {
      return (
        <>
          <RemoteBanner endsAt={session.data.ends_at ?? Date.now()} onEnded={() => void session.refetch()} />
          <Laptop />
        </>
      );
    }
    return <PhoneApp />;
  }
  return <Laptop />;
}

/** Where each old X Manager tab went when it became Today, Posts and Setup. */
const X_MOVED: [string, string][] = [
  ["build-in-public", "/x"],
  ["suggestions", "/x"],
  ["replies", "/x"],
  ["queue", "/x"],
  ["automation", "/x/posts"],
  ["activity", "/x/posts"],
  ["autopilot", "/x/posts"],
  ["performance", "/x/posts"],
  ["drafts", "/x/posts"],
  ["history", "/x/posts"],
  ["learned", "/x/setup#voice"],
  ["voice", "/x/setup#voice"],
  ["accounts", "/x/setup#accounts"],
  ["projects", "/x/setup#projects"],
];

function Laptop() {
  return (
    <Routes>
      <Route path="shot/:name" element={<ShotPage />} />
      <Route element={<Shell />}>
        <Route index element={<NewChat />} />
        <Route path="c/:id" element={<ChatPage />} />
        <Route path="inbox" element={<Navigate to="/jobs" replace />} />
        <Route path="x" element={<XLayout />}>
          <Route index element={<Today />} />
          <Route path="posts" element={<Posts />} />
          <Route path="setup" element={<Setup />} />
          {/* Every older X Manager path goes to where its controls now live. */}
          {X_MOVED.map(([from, to]) => (
            <Route key={from} path={from} element={<Navigate to={to} replace />} />
          ))}
          <Route path="*" element={<Navigate to="/x" replace />} />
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
        <Route path="trash" element={<TrashPage />} />
        <Route path="*" element={<NewChat />} />
      </Route>
    </Routes>
  );
}
