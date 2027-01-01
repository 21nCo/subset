export type Surface = 'web' | 'macos' | 'ios' | 'embed' | 'agent-cli' | 'agent-view';
export type ReleaseState = 'planned' | 'building' | 'available';
export type HttpsUrl = `https://${string}`;

/**
 * A surface whose artifact and route have been verified (AGENTS.md rule 4). Add one only after the
 * release check passes; `scripts/check-workspaces.mjs` validates the shape.
 */
export interface AvailableSurface {
  surface: Surface;
  /** Released version, for example `0.1.0`. */
  version: string;
  /** Direct link to the verified artifact (download, store listing, package page, or hosted app). */
  url: HttpsUrl;
  /**
   * Release page with notes and checksums for a file download; for a package without `sha256` (an npm CLI), the
   * tagged source of the release. The directory labels the link accordingly.
   */
  releaseUrl: HttpsUrl;
  /** SHA-256 of the artifact at `url`, when it is a file. The directory offers a "Download" only for these. */
  sha256?: string;
  /** Short system requirements, for example `macOS 14 or later`. */
  requirements?: string;
}

export interface CapabilityListing {
  id: string;
  name: string;
  summary: string;
  /** `available` once at least one surface is available; other proposed surfaces may still be in progress. */
  state: ReleaseState;
  /** Every surface intended for this capability, including the available ones. */
  proposedSurfaces: readonly Surface[];
  availableSurfaces: readonly AvailableSurface[];
}

export const capabilities = [
  {
    id: 'usage',
    name: 'Usage dashboard',
    summary: 'See quota, reset times, credit balances, spend, and budgets for configured accounts on your computer.',
    state: 'available',
    proposedSurfaces: ['web', 'embed', 'agent-cli', 'agent-view'],
    // The local CLI and dashboard (`subset usage`), published to npm with provenance from the usage-v0.2.1 tag.
    availableSurfaces: [
      {
        surface: 'agent-cli',
        version: '0.2.1',
        url: 'https://www.npmjs.com/package/@subset.dev/usage/v/0.2.1',
        releaseUrl: 'https://github.com/21nCo/subset/tree/usage-v0.2.1/packages/usage-cli',
        requirements: 'Node.js 22 or later'
      }
    ]
  },
  {
    id: 'launcher',
    name: 'Launcher',
    summary: 'Open apps and files, run shortcuts, arrange windows, pick emoji, calculate, and jot quick notes from one keyboard bar on the Mac.',
    state: 'building',
    proposedSurfaces: ['macos'],
    availableSurfaces: []
  },
  {
    id: 'clipboard',
    name: 'Clipboard',
    summary: 'Keep a private, searchable history of everything you copy, and paste any earlier item back on the Mac or from an iPhone keyboard.',
    state: 'building',
    proposedSurfaces: ['macos', 'ios'],
    availableSurfaces: []
  },
  {
    id: 'screenshot',
    name: 'Screenshot',
    summary: 'Capture, record, annotate, and pin what is on screen from the macOS menu bar, with optional self-hosted share links.',
    state: 'available',
    proposedSurfaces: ['macos'],
    availableSurfaces: [
      {
        surface: 'macos',
        version: '1.0.0',
        url: 'https://github.com/21nCo/subset/releases/download/macos/screenshot/v1.0.0/Screenshot-1.0.0.dmg',
        releaseUrl: 'https://github.com/21nCo/subset/releases/tag/macos/screenshot/v1.0.0',
        sha256: 'b79f8d963313c529e717dd3dd9c31fb7fb707a540d2e0dda48991d885768e540',
        requirements: 'macOS 14 or later, Apple silicon or Intel'
      }
    ]
  },
  {
    id: 'annotate',
    name: 'Annotate',
    summary: 'Mark up a PDF with ink, highlights, notes, shapes, and links, then export an annotated copy while the original stays untouched.',
    state: 'building',
    proposedSurfaces: ['web', 'macos', 'ios', 'embed', 'agent-view'],
    availableSurfaces: []
  },
  {
    id: 'dictate',
    name: 'Dictate',
    summary: 'Hold fn, speak, and insert locally transcribed text into the app where your cursor is.',
    state: 'building',
    proposedSurfaces: ['macos'],
    availableSurfaces: []
  },
  {
    id: 'breaks',
    name: 'Breaks',
    summary: 'Take well-timed screen breaks on Mac, iPhone, and iPad, with a menu bar timer, smart pause, optional Screen Time shields, and on-device history.',
    state: 'available',
    proposedSurfaces: ['macos', 'ios'],
    availableSurfaces: [
      {
        surface: 'macos',
        version: '0.1.1',
        url: 'https://github.com/21nCo/subset/releases/download/macos/breaks/v0.1.1/Breaks-0.1.1.dmg',
        releaseUrl: 'https://github.com/21nCo/subset/releases/tag/macos/breaks/v0.1.1',
        sha256: '78a9fdb36ff2babb3291d6c0ceca7f4c4d49475b3eb89c7cd8d284f3b72440cb',
        requirements: 'macOS 14 or later, Apple silicon or Intel'
      }
    ]
  },
  {
    id: 'minutes',
    name: 'Minutes',
    summary: 'Send a visible notetaker bot to a Google Meet or Zoom call and keep the meeting audio locally.',
    state: 'building',
    proposedSurfaces: ['macos', 'agent-cli'],
    availableSurfaces: []
  },
  {
    id: 'point-in-time',
    name: 'pointInTime',
    summary: 'See where your day went: the apps, windows, and sites you worked in, recorded on your Mac in three-minute blocks.',
    state: 'building',
    proposedSurfaces: ['macos', 'agent-cli'],
    availableSurfaces: []
  },
  {
    id: 'record',
    name: 'Record',
    summary: 'Record audio with a live waveform, keep clips on your device, and see the timer from anywhere.',
    state: 'building',
    proposedSurfaces: ['macos', 'ios'],
    availableSurfaces: []
  },
  {
    id: 'system',
    name: 'System',
    summary: 'See where your Mac’s CPU, memory, and disk space go, grouped by the app, tool, project, or container they came from.',
    state: 'planned',
    proposedSurfaces: ['macos', 'agent-cli'],
    availableSurfaces: []
  },
  {
    id: 'hop',
    name: 'Hop',
    summary: 'Switch between individual windows from the keyboard on the Mac, with app icons, titles, and optional window previews.',
    state: 'planned',
    proposedSurfaces: ['macos'],
    availableSurfaces: []
  },
  {
    id: 'timer',
    name: 'Timer',
    summary: 'Run several countdowns, stopwatches, and interval workouts at once from the terminal, an AI agent, a local web board, or the Mac menu bar.',
    state: 'building',
    proposedSurfaces: ['web', 'macos', 'embed', 'agent-cli', 'agent-view'],
    availableSurfaces: []
  },
  {
    id: 'bookmarks',
    name: 'Bookmarks',
    summary: 'Save web links with their titles, descriptions, and preview images on a server you host, and find them again from a browser, the terminal, or an AI agent.',
    state: 'planned',
    proposedSurfaces: ['web', 'agent-cli', 'agent-view'],
    availableSurfaces: []
  },
  {
    id: 'subset',
    name: 'Subset',
    summary: 'See which Subset apps are on your Mac, and install or update them from the menu bar.',
    state: 'planned',
    proposedSurfaces: ['macos'],
    availableSurfaces: []
  }
] as const satisfies readonly CapabilityListing[];
