import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import { GraduationCap, Keyboard, MessageSquare, MessageSquarePlus, Moon, OctagonX, RefreshCw, Search, Sun, type LucideIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { api } from "../api";
import { useRuns } from "../chat/runs";
import { emit, OPEN_PALETTE_EVENT, OPEN_SHORTCUTS_EVENT } from "../shell/events";
import { PLACES } from "../shell/places";
import { useNeedsYouCount } from "../shell/useNeedsYou";
import { useRefreshMyPosts } from "../x/hooks";
import { useStopEverything } from "../x/pilot";
import { useLearnNow } from "./learning";

/** Search chats, jump between screens, run quick actions or start a chat. Opens with Ctrl+K. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { resolvedTheme, setTheme } = useTheme();
  const { ask } = useRuns();
  const refresh = useRefreshMyPosts();
  const stopEverything = useStopEverything();
  const learnNow = useLearnNow();
  const needsYou = useNeedsYouCount();
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.sessions });
  const chats = sessions.data?.filter((session) => (session.kind ?? "chat") === "chat") ?? [];
  const light = resolvedTheme === "light";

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

        {needsYou > 0 && (
          <Command.Group heading="Needs you">
            <Item icon={MessageSquare} label={`${needsYou} waiting in the Job Manager`} onSelect={() => run(() => void navigate("/jobs"))} />
          </Command.Group>
        )}

        <Command.Group heading="Go to">
          {PLACES.map(({ path, label, icon, keys }) => (
            <Item key={path} icon={icon} label={label} keys={keys} onSelect={() => run(() => void navigate(path))} />
          ))}
        </Command.Group>

        <Command.Group heading="Actions">
          <Item icon={OctagonX} label="X Manager: stop everything" onSelect={() => run(() => stopEverything.mutate())} />
          <Item icon={GraduationCap} label="Sync rules and voice now" onSelect={() => run(() => learnNow.mutate())} />
          <Item icon={RefreshCw} label="Refresh from X" onSelect={() => run(() => refresh.mutate())} />
          <Item icon={light ? Moon : Sun} label={light ? "Switch to dark theme" : "Switch to light theme"} onSelect={() => run(() => setTheme(light ? "dark" : "light"))} />
          <Item icon={Keyboard} label="Keyboard shortcuts" keys="?" onSelect={() => run(() => emit(OPEN_SHORTCUTS_EVENT))} />
        </Command.Group>

        {chats.length > 0 && (
          <Command.Group heading="Recent chats">
            {chats.map((chat) => {
              const label = chat.title?.trim() || `Chat ${chat.id}`;
              return <Item key={chat.id} icon={MessageSquare} label={label.slice(0, 80)} value={`chat ${chat.id} ${label}`} onSelect={() => run(() => void navigate(`/c/${chat.id}`))} />;
            })}
          </Command.Group>
        )}
      </Command.List>
    </Command.Dialog>
  );
}

type ItemProps = { icon: LucideIcon; label: string; value?: string; keys?: string; forceMount?: boolean; onSelect: () => void };

function Item({ icon: Icon, label, value = label, keys, forceMount, onSelect }: ItemProps) {
  return (
    <Command.Item value={value} forceMount={forceMount} onSelect={onSelect}>
      <Icon aria-hidden="true" />
      <span className="truncate">{label}</span>
      {keys && (
        <span className="palette-keys">
          {keys.split(" ").map((key) => (
            <kbd key={key}>{key}</kbd>
          ))}
        </span>
      )}
    </Command.Item>
  );
}
