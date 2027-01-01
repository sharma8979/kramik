/** Injection tokens. Kept free of imports so modules cannot form cycles through them. */
export const CONFIG = Symbol('config');
export const DB = Symbol('db');
export const REDIS = Symbol('redis');
export const LOGGER = Symbol('logger');
export const SMS = Symbol('sms');
export const PUSH = Symbol('push');
export const STORAGE = Symbol('storage');
export const GATEWAY = Symbol('gateway');
