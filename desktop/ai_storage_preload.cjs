'use strict';

/**
 * Sandboxed preload script for Electron Smart AI storage IPC.
 * Only imports `electron` (fully compatible with `sandbox: true`).
 * Strictly allowlists channels — never exposes raw key retrieval or arbitrary IPC.
 */
const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_CHANNELS = new Set([
  'ai:storage:status',
  'ai:storage:wipe',
  'ai:conv:create',
  'ai:conv:list',
  'ai:conv:rename',
  'ai:conv:delete',
  'ai:conv:restore',
  'ai:conv:purge',
  'ai:msg:append',
  'ai:msg:list',
  'ai:mem:upsert',
  'ai:mem:list',
  'ai:mem:delete',
  'ai:plan:save',
  'ai:plan:status',
  'ai:plan:list',
  'ai:pref:set',
  'ai:pref:get',
  'ai:examDetail:put',
  'ai:examDetail:get',
  'ai:examDetail:has',
  'ai:examDetail:delete',
  'ai:examDetail:listIds',
  'ai:key:set',
  'ai:key:status',
  'ai:key:listConfigured',
  'ai:key:delete',
  'ai:key:clearAll',
  'ai:http:request',
  'ai:http:cancel'
]);

contextBridge.exposeInMainWorld('SMART_AI_DESKTOP', Object.freeze({
  invoke(channel, payload) {
    if (typeof channel !== 'string' || !ALLOWED_CHANNELS.has(channel)) {
      return Promise.resolve({ ok: false, code: 'CHANNEL_DENIED' });
    }
    return ipcRenderer.invoke(channel, payload && typeof payload === 'object' ? payload : {});
  },
  onHttpEvent(handler) {
    if (typeof handler !== 'function') return () => {};
    const wrapped = (_event, data) => {
      if (data && typeof data === 'object') handler(data);
    };
    ipcRenderer.on('ai:http:event', wrapped);
    return () => {
      ipcRenderer.removeListener('ai:http:event', wrapped);
    };
  }
}));
