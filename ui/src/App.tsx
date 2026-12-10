import { Route, Routes } from "react-router";

import { ChatPage, NewChat } from "./chat/ChatPage";
import { Analytics } from "./screens/Analytics";
import { Replies } from "./screens/Replies";
import { Settings } from "./screens/Settings";
import { Shell } from "./shell/Shell";
import { Learned } from "./x/Learned";
import { XLayout } from "./x/XLayout";
import { XQueue } from "./x/XQueue";
import { XStream } from "./x/XStream";

export function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<NewChat />} />
        <Route path="c/:id" element={<ChatPage />} />
        <Route path="x" element={<XLayout />}>
          <Route index element={<XStream />} />
          <Route path="queue" element={<XQueue />} />
          <Route path="replies" element={<Replies />} />
          <Route path="performance" element={<Analytics />} />
          <Route path="learned" element={<Learned />} />
        </Route>
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<NewChat />} />
      </Route>
    </Routes>
  );
}
