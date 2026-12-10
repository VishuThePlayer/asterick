import { ArrowDownUp, AtSign, Asterisk, Bot, Briefcase, Camera, ChevronsUpDown, Clock, Eye, Globe, Keyboard, MousePointerClick, PanelTop, Paperclip, Pencil, Search, Server, Wrench, type LucideIcon } from 'lucide-react';
import type { OwnerLook } from '../../lib/callers';

const OWNER_ICONS: Record<OwnerLook['icon'], LucideIcon> = { asterisk: Asterisk, bot: Bot, briefcase: Briefcase, server: Server };

export function OwnerIcon({ icon, size = 16 }: { icon: OwnerLook['icon']; size?: number }) {
  const Icon = OWNER_ICONS[icon];
  return <Icon size={size} aria-hidden="true" />;
}

const TOOL_ICONS: Record<string, LucideIcon> = {
  navigate: Globe, open_tab: Globe, focus_tab: Globe,
  read_page: Eye, get_page_text: Eye, read_article: Eye, inspect_design: Eye,
  find: Search, web_search: Search, linkedin_search: Search,
  x_read_timeline: AtSign,
  screenshot: Camera,
  click: MousePointerClick,
  type: Pencil, form_input: Pencil, fill_form: Pencil,
  select_option: ChevronsUpDown,
  key: Keyboard,
  upload_resume: Paperclip,
  scroll: ArrowDownUp,
  tabs_list: PanelTop, switch_tab: PanelTop,
  wait: Clock,
};

export function ToolIcon({ tool, size = 14 }: { tool: string; size?: number }) {
  const Icon = TOOL_ICONS[tool] ?? Wrench;
  return <Icon size={size} aria-hidden="true" />;
}
