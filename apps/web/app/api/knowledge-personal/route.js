import {createPersonalHandler} from '../lib/knowledge/personal-notes.js';
export const runtime='nodejs';
export const maxDuration=30;
export const GET=createPersonalHandler();
export const PUT=GET;
