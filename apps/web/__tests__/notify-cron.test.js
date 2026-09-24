import {it,expect,vi,afterEach} from 'vitest';
const fake=vi.hoisted(()=>({allowed:false,send:vi.fn(async()=>true)}));
vi.mock('../app/api/lib/notion',()=>({cronAuth:()=>fake.allowed,getNotion:()=>null,shanghaiToday:()=> '2026-09-24'}));
vi.mock('../app/api/lib/telegram',()=>({sendTelegram:fake.send}));
import {GET} from '../app/api/notify/route.js';
afterEach(()=>{vi.unstubAllEnvs();fake.allowed=false;fake.send.mockClear();});
it('unauthorized GET never delivers',async()=>{expect((await GET(new Request('https://pa.test/api/notify?type=morning'))).status).toBe(401);expect(fake.send).not.toHaveBeenCalled();});
it('authorized cron stays off until the migration choice explicitly enables it',async()=>{fake.allowed=true;vi.stubEnv('NOTIFY_CRON_ENABLED','');expect(await (await GET(new Request('https://pa.test/api/notify?type=morning'))).json()).toMatchObject({status:'disabled'});expect(fake.send).not.toHaveBeenCalled();});
it('enabled cron dispatches query-string morning through the existing delivery path',async()=>{fake.allowed=true;vi.stubEnv('NOTIFY_CRON_ENABLED','on');expect(await (await GET(new Request('https://pa.test/api/notify?type=morning'))).json()).toMatchObject({ok:true,type:'morning'});expect(fake.send).toHaveBeenCalledTimes(1);});
