import {createHandler} from '../lib/brain-reading/http.js';
import {readingRuntime} from '../lib/brain-reading/runtime.js';
import {resolveAuthorizedUser} from '../lib/auth/resolve-user.js';
export const runtime='nodejs';
export const maxDuration=30;
export const POST=createHandler({env:()=>process.env,authenticate:request=>resolveAuthorizedUser(request,{integrationToken:null}),service:()=>readingRuntime()});
