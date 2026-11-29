import { mediaBrowserRefresh } from '@transcoda/plugin-media-server-common';
import { embyApi } from './auth.ts';

export const refresh = mediaBrowserRefresh('emby', embyApi);
