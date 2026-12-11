import type { Messages } from '../../types';
import { common } from './common';
import { app } from './app';
import { design } from './design';
import { errors } from './errors';
import { units } from './units';
import { assistant } from './assistant';
import { shared } from './shared';
import { assets } from './assets';
import { review } from './review';
import { settings } from './settings';
import { docs } from './docs';
import { overview } from './overview';
import { tree } from './tree';
import { git } from './git';
import { hygiene } from './hygiene';
import { cleanup } from './cleanup';

export const zhCN: Messages = { common, app, design, errors, units, assistant, shared, assets, review, settings, docs, overview, tree, git, hygiene, cleanup };
