import { mediaBrowserRefresh } from '@transcoda/plugin-media-server-common';
import { jellyfinApi } from './auth.ts';

export const refresh = mediaBrowserRefresh('jellyfin', jellyfinApi);
