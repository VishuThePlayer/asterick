import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, GraduationCap, Keyboard, MessageSquare, MessageSquarePlus, Moon, OctagonX, RefreshCw, Sun } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { api } from "../api";
import { useRuns } from "../chat/runs";
import { CommandPalette as ArcCommandPalette, type CommandItem } from "../kit/arc/CommandPalette";
import { emit, OPEN_PALETTE_EVENT, OPEN_SHORTCUTS_EVENT } from "../shell/events";
import { PLACES } from "../shell/places";
import { useNeedsYouCount } from "../shell/useNeedsYou";
import { useRefreshMyPosts } from "../x/hooks";
import { useStopEverything } from "../x/pilot";
import { useLearnNow } from "./learning";

type Command = CommandItem & { run: () => void };

/**
 * Search chats, jump between screens, run quick actions or start a chat. Opens with Ctrl+K. Arc's palette in a native
 * dialog. Loaded on first use, so `startOpen` stands for the press that loaded it.
 */
export function CommandPalette({ startOpen = false }: { startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const dialog = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { resolvedTheme, setTheme } = useTheme();
  const { ask } = useRuns();
  // `mutate` keeps its identity between renders, so the list below is built once per change of data.
  const { mutate: refresh } = useRefreshMyPosts();
  const { mutate: stopEverything } = useStopEverything();
  const { mutate: learnNow } = useLearnNow();
  const needsYou = useNeedsYouCount();
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.sessions });
  const light = resolvedTheme === "light";

  const { mutate: startChat } = useMutation({
    mutationFn: async (text: string) => {
      const id = await api.createSession();
      void ask(id, text);
      return id;
    },
    onSuccess: async (id) => {
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void navigate(`/c/${id}`);
    },
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_PALETTE_EVENT, onOpen);
    };
  }, []);

  // The dialog opens with the palette and closes only after the palette has left, so the exit is seen.
  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);
  const close = useCallback(() => setOpen(false), []);

  const commands = useMemo<Command[]>(() => {
    const chats = sessions.data?.filter((session) => (session.kind ?? "chat") === "chat") ?? [];
    return [
      ...(needsYou > 0 ? [{ id: "needs-you", group: "Needs you", label: `${needsYou} waiting in the Job Manager`, icon: <CircleAlert />, tone: "attention" as const, verb: "Go there", keywords: ["inbox", "approve", "failed"], run: () => void navigate("/jobs") }] : []),
      ...PLACES.map(({ path, label, icon: Icon, keys }) => ({ id: `go:${path}`, group: "Go to", label, icon: <Icon />, shortcut: keys, verb: "Go there", run: () => void navigate(path) })),
      { id: "stop", group: "Actions", label: "X Manager: stop everything", icon: <OctagonX />, verb: "Stop everything", keywords: ["pause", "halt", "autopilot", "off"], run: () => stopEverything() },
      { id: "learn", group: "Actions", label: "Sync rules and voice now", icon: <GraduationCap />, verb: "Sync now", keywords: ["learning", "learn"], run: () => learnNow() },
      { id: "refresh", group: "Actions", label: "Refresh from X", icon: <RefreshCw />, verb: "Refresh", keywords: ["reload", "posts", "numbers"], run: () => refresh() },
      { id: "theme", group: "Actions", label: light ? "Switch to dark theme" : "Switch to light theme", icon: light ? <Moon /> : <Sun />, verb: "Switch", keywords: ["appearance", "mode", "light", "dark"], run: () => setTheme(light ? "dark" : "light") },
      { id: "shortcuts", group: "Actions", label: "Keyboard shortcuts", icon: <Keyboard />, shortcut: "?", verb: "Show them", keywords: ["keys", "help"], run: () => emit(OPEN_SHORTCUTS_EVENT) },
      ...chats.map((chat) => ({ id: `chat:${chat.id}`, group: "Recent chats", label: (chat.title?.trim() || `Chat ${chat.id}`).slice(0, 80), icon: <MessageSquare />, verb: "Open the chat", keywords: [String(chat.id), "chat"], run: () => void navigate(`/c/${chat.id}`) })),
    ];
  }, [sessions.data, needsYou, light, navigate, stopEverything, learnNow, refresh, setTheme]);

  // A question is always an answer to Enter: with nothing else matching it is the only row.
  const askRow = useCallback((question: string): Command => ({ id: "ask", group: "Ask", label: `Ask in a new chat: ${question}`, icon: <MessageSquarePlus />, verb: "Ask in a new chat", run: () => startChat(question) }), [startChat]);
  const asking = useRef<Command | null>(null);
  const fallback = useCallback(
    (question: string) => {
      asking.current = askRow(question);
      return asking.current;
    },
    [askRow],
  );

  // Close first, then act, so the result isn't hidden behind the dialog.
  const select = (item: CommandItem) => {
    const command = item.id === "ask" ? asking.current : commands.find((one) => one.id === item.id);
    close();
    command?.run();
  };

  return (
    <dialog
      ref={dialog}
      className="palette-dialog"
      aria-label="Command palette"
      data-closing={!open || undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClose={close}
      onClick={(event) => event.target === event.currentTarget && close()}
    >
      <AnimatePresence onExitComplete={() => dialog.current?.close()}>
        {open && <ArcCommandPalette key="palette" items={commands} fallback={fallback} loading={sessions.isPending ? { group: "Recent chats", rows: 3 } : undefined} placeholder="Search screens, actions and chats, or ask a question" onSelect={select} onClose={close} autoFocus />}
      </AnimatePresence>
    </dialog>
  );
}
