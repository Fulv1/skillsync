/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `manage-skills` command */
  export type ManageSkills = ExtensionPreferences & {}
  /** Preferences accessible in the `fanout-targets` command */
  export type FanoutTargets = ExtensionPreferences & {}
  /** Preferences accessible in the `sync-all` command */
  export type SyncAll = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `manage-skills` command */
  export type ManageSkills = {}
  /** Arguments passed to the `fanout-targets` command */
  export type FanoutTargets = {}
  /** Arguments passed to the `sync-all` command */
  export type SyncAll = {}
}

