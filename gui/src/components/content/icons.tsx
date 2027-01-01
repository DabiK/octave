import type { ComponentChildren } from "preact";

function Icon({ size = 14, children }: { size?: number; children: ComponentChildren }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      {children}
    </svg>
  );
}
export const ChevronRight = () => <Icon><path d="M9 6l6 6-6 6" /></Icon>;
export const ChevronDown = () => <Icon><path d="M6 9l6 6 6-6" /></Icon>;
export const Plus = () => <Icon size={16}><path d="M12 5v14M5 12h14" /></Icon>;
export const Sliders = () => <Icon size={16}><path d="M3 7h4m4 0h10M3 17h10m4 0h4" /><circle cx="9" cy="7" r="2" /><circle cx="15" cy="17" r="2" /></Icon>;
export const More = () => <Icon><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></Icon>;
export const ArchiveBox = () => <Icon><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11h14V8m-9 4h4" /></Icon>;
export const ListChecks = () => <Icon><path d="m3 6 2 2 3-4m-5 13 2 2 3-4M11 7h10m-10 10h10" /></Icon>;
export const Trash = () => <Icon><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7" /></Icon>;
export const Pencil = () => <Icon><path d="m15 5 4 4M4 16 17 3a2.83 2.83 0 0 1 4 4L8 20l-5 1z" /></Icon>;
export const Close = () => <Icon><path d="m6 6 12 12M6 18 18 6" /></Icon>;
export const Gear = () => <Icon size={16}><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" /></Icon>;
export const Book = () => <Icon size={16}><path d="M12 6.5C10 5 7 4.5 3 5v14c4-.5 7 0 9 1.5 2-1.5 5-2 9-1.5V5c-4-.5-7 0-9 1.5zM12 6.5v14" /></Icon>;
export const Branch = () => <Icon size={16}><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="8" r="2" /><path d="M6 7v10M18 10c0 4-6 3-6 7" /></Icon>;
export const Warning = ({ size = 16 }: { size?: number }) => <Icon size={size}><path d="M12 4l9 16H3zM12 10v4M12 17h.01" /></Icon>;
export const Stop = () => <Icon><rect x="7" y="7" width="10" height="10" rx="1.5" /></Icon>;
export const Paperclip = () => <Icon size={17}><path d="m20.5 11.5-8.8 8.8a6 6 0 0 1-8.5-8.5l9.5-9.5a4 4 0 0 1 5.7 5.7l-9.5 9.5a2 2 0 0 1-2.8-2.8l8.8-8.8" /></Icon>;
export const Send = () => <Icon size={16}><path d="M12 19V5M6 11l6-6 6 6" /></Icon>;
export const Download = () => <Icon size={16}><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" /></Icon>;
export const Search = () => <Icon><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" /></Icon>;
export const Star = () => <Icon><path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z" /></Icon>;
export const Folder = () => <Icon><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></Icon>;
export const Prompt = ({ size = 30 }: { size?: number }) => <Icon size={size}><rect x="3" y="4" width="18" height="16" rx="4" /><path d="M7.5 10l3 2.5-3 2.5M13 15.5h4" /></Icon>;
export const Check = ({ size = 12 }: { size?: number }) => <Icon size={size}><path d="M5 12l5 5 9-10" /></Icon>;
export const Copy = () => <Icon size={15}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></Icon>;
export const PanelLeft = () => <Icon size={18}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /></Icon>;
export const PanelRight = () => <Icon size={18}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M15 4v16" /></Icon>;
export const Expand = () => <Icon size={16}><path d="M14 4h6v6M20 4l-6 6M4 14v6h6M4 20l6-6" /></Icon>;
export const Restore = () => <Icon size={16}><path d="M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6" /></Icon>;
export const File = () => <Icon><path d="M6 3h8l5 5v13H5V3zM14 3v6h5M9 13h6M9 17h4" /></Icon>;
export const Refresh = () => <Icon><path d="M20 10a8 8 0 1 0-2 8M20 4v6h-6" /></Icon>;
export const Back = () => <Icon size={16}><path d="M20 12H4m7-7-7 7 7 7" /></Icon>;
export const People = () => <Icon><circle cx="9" cy="8" r="3.5" /><path d="M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M16 5a3.5 3.5 0 0 1 0 6.5M18 14a5 5 0 0 1 4 5v1" /></Icon>;
export const Workflow = () => <Icon><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /><path d="M6.5 10v4a3.5 3.5 0 0 0 3.5 3.5h4" /></Icon>;
export const Braces = () => <Icon><path d="M9 3H8a2 2 0 0 0-2 2v4a3 3 0 0 1-3 3 3 3 0 0 1 3 3v4a2 2 0 0 0 2 2h1M15 3h1a2 2 0 0 1 2 2v4a3 3 0 0 0 3 3 3 3 0 0 0-3 3v4a2 2 0 0 1-2 2h-1" /></Icon>;
export const Layers = () => <Icon><path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5" /></Icon>;
export const Chat = () => <Icon><path d="M21 14a4 4 0 0 1-4 4H9l-6 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" /></Icon>;
export const Memory = () => <Icon><circle cx="12" cy="12" r="2.5" /><circle cx="5" cy="6" r="1.5" /><circle cx="19" cy="6" r="1.5" /><circle cx="5" cy="18" r="1.5" /><circle cx="19" cy="18" r="1.5" /><path d="m6.2 7.1 3.7 3.2M17.8 7.1l-3.7 3.2M6.2 16.9l3.7-3.2M17.8 16.9l-3.7-3.2" /></Icon>;
export const Moon = () => <Icon><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" /></Icon>;
export const Flag = () => <Icon><path d="M5 21V4m0 1c4-2.5 8 2.5 14 0v9c-6 2.5-10-2.5-14 0" /></Icon>;
export const Clock = () => <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></Icon>;
export const Plug = () => <Icon><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4" /></Icon>;
export const Bell = () => <Icon><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4" /></Icon>;
export const Laptop = () => <Icon><rect x="4" y="5" width="16" height="11" rx="2" /><path d="M2 20h20" /></Icon>;
export const Cloud = () => <Icon><path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5z" /></Icon>;
export const Terminal = () => <Icon><path d="m5 7 5 5-5 5M12 18h7" /></Icon>;
