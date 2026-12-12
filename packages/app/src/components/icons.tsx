import type { ReactNode } from 'react';

/** Original line icons, drawn for this project on a 20 x 20 grid. Decorative: hidden from assistive tech. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 20 20"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** The product mark: the schematic symbol of a resistor. */
export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" width="24" height="24" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="var(--accent)" />
      <path
        d="M3 16h5l2-6 4 12 4-12 4 12 2-6h5"
        fill="none"
        stroke="var(--accent-ink)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function RunIcon() {
  return (
    <Icon>
      <path d="M6.5 4.5v11l9-5.5z" fill="currentColor" />
    </Icon>
  );
}

export function PauseIcon() {
  return (
    <Icon>
      <path d="M7 4.5v11M13 4.5v11" strokeWidth="2.2" />
    </Icon>
  );
}

export function ResetIcon() {
  return (
    <Icon>
      <path d="M4.5 10a5.5 5.5 0 1 0 1.8-4.1" />
      <path d="M4 3.5v3h3" />
    </Icon>
  );
}

export function SunIcon() {
  return (
    <Icon>
      <circle cx="10" cy="10" r="3.2" />
      <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" />
    </Icon>
  );
}

export function MoonIcon() {
  return (
    <Icon>
      <path d="M16 11.5A6.5 6.5 0 0 1 8.5 4a6.5 6.5 0 1 0 7.5 7.5z" />
    </Icon>
  );
}

export function SearchIcon() {
  return (
    <Icon>
      <circle cx="9" cy="9" r="5" />
      <path d="M13 13l3.5 3.5" />
    </Icon>
  );
}

export function NewIcon() {
  return (
    <Icon>
      <path d="M11.5 3H5.5v14h9V6z" />
      <path d="M11.5 3v3h3M10 9.5v4M8 11.5h4" />
    </Icon>
  );
}

/** Four tiles: the gallery of examples and projects. */
export function ProjectsIcon() {
  return (
    <Icon>
      <rect x="3" y="3" width="6" height="6" rx="1.2" />
      <rect x="11" y="3" width="6" height="6" rx="1.2" />
      <rect x="3" y="11" width="6" height="6" rx="1.2" />
      <rect x="11" y="11" width="6" height="6" rx="1.2" />
    </Icon>
  );
}

export function OpenIcon() {
  return (
    <Icon>
      <path d="M3 15.5v-10h4.5l1.5 2h6.5v2" />
      <path d="M3 15.5l2-6h12.5l-2 6z" />
    </Icon>
  );
}

export function SaveIcon() {
  return (
    <Icon>
      <path d="M10 3.5v8.5M6.5 8.5L10 12l3.5-3.5" />
      <path d="M4 13.5v3h12v-3" />
    </Icon>
  );
}

export function UndoIcon() {
  return (
    <Icon>
      <path d="M7.5 5L4 8.5 7.5 12" />
      <path d="M4 8.5h7.5a4 4 0 0 1 0 8H9" />
    </Icon>
  );
}

export function RedoIcon() {
  return (
    <Icon>
      <path d="M12.5 5L16 8.5 12.5 12" />
      <path d="M16 8.5H8.5a4 4 0 0 0 0 8H11" />
    </Icon>
  );
}

export function CloseIcon() {
  return (
    <Icon>
      <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" />
    </Icon>
  );
}

export function ProbeIcon() {
  return (
    <Icon>
      <path d="M4 16l5.5-5.5" />
      <path d="M9 8l3 3 4.5-6.5z" />
    </Icon>
  );
}

export function StepIcon() {
  return (
    <Icon>
      <path d="M5 4.5v11l7-5.5z" fill="currentColor" />
      <path d="M14.5 4.5v11" strokeWidth="2.2" />
    </Icon>
  );
}
