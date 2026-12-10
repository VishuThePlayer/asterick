import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import { BarChart3, BookOpen, Inbox, MessageSquare, MessageSquarePlus, Moon, RefreshCw, Reply, Search, Settings, Zap, type LucideIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { api } from "../api";
import { useRuns } from "../chat/runs";
import { useRefreshMyPosts } from "../screens/Analytics";

/** Anything can open the command palette by dispatching this event. */
export const OPEN_PALETTE_EVENT = "command-palette:open";

const PLACES: { path: string; label: string; icon: LucideIcon }[] = [
  { path: "/x", label: "X Manager", icon: Zap },
  { path: "/x/queue", label: "Draft queue", icon: Inbox },
  { path: "/x/replies", label: "Replies", icon: Reply },
  { path: "/x/performance", label: "Performance", icon: BarChart3 },
  { path: "/x/learned", label: "What it learned", icon: BookOpen },
  { path: "/settings", label: "Settings", icon: Settings },
];

/** Search chats, jump between screens, run quick actions or start a chat. Opens with Ctrl+K. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { resolvedTheme, setTheme } = useTheme();
  const { ask } = useRuns();
  const refresh = useRefreshMyPosts();
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.sessions });
  const chats = sessions.data?.filter((session) => (session.kind ?? "chat") === "chat") ?? [];

  const startChat = useMutation({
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

  const close = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  // Close first, then act, so the result isn't hidden behind the dialog.
  const run = (action: () => void) => {
    close(false);
    action();
  };

  const question = query.trim();

  return (
    <Command.Dialog open={open} onOpenChange={close} label="Command palette" overlayClassName="palette-overlay" contentClassName="palette">
      <div className="palette-input-row">
        <Search aria-hidden="true" />
        <Command.Input className="palette-input" value={query} onValueChange={setQuery} placeholder="Search chats and screens, or type a question…" />
        <kbd>Esc</kbd>
      </div>
      <Command.List className="palette-list">
        <Command.Empty className="palette-empty">Nothing matches that.</Command.Empty>

        {question && (
          <Command.Group heading="Ask">
            <Item icon={MessageSquarePlus} label={`Ask in a new chat: ${question}`} value={`ask ${question}`} forceMount onSelect={() => run(() => startChat.mutate(question))} />
          </Command.Group>
        )}

        <Command.Group heading="Go to">
          <Item icon={MessageSquarePlus} label="New chat" onSelect={() => run(() => void navigate("/"))} />
          {PLACES.map(({ path, label, icon }) => (
            <Item key={path} icon={icon} label={label} onSelect={() => run(() => void navigate(path))} />
          ))}
        </Command.Group>

        {chats.length > 0 && (
          <Command.Group heading="Chats">
            {chats.map((chat) => {
              const label = chat.title?.trim() || `Chat ${chat.id}`;
              return <Item key={chat.id} icon={MessageSquare} label={label.slice(0, 80)} value={`chat ${chat.id} ${label}`} onSelect={() => run(() => void navigate(`/c/${chat.id}`))} />;
            })}
          </Command.Group>
        )}

        <Command.Group heading="Actions">
          <Item icon={RefreshCw} label="Refresh from X" onSelect={() => run(() => refresh.mutate())} />
          <Item
            icon={Moon}
            label={resolvedTheme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            onSelect={() => run(() => setTheme(resolvedTheme === "light" ? "dark" : "light"))}
          />
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}

type ItemProps = { icon: LucideIcon; label: string; value?: string; forceMount?: boolean; onSelect: () => void };

function Item({ icon: Icon, label, value = label, forceMount, onSelect }: ItemProps) {
  return (
    <Command.Item value={value} forceMount={forceMount} onSelect={onSelect}>
      <Icon aria-hidden="true" />
      <span className="truncate">{label}</span>
    </Command.Item>
  );
}
