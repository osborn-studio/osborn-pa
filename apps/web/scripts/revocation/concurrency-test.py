"""Synthetic cross-session visibility and rollback on the harness-owned socket."""
import os, select, subprocess, sys, time, uuid
args=[sys.argv[1],'-X','-qAt','-h',sys.argv[2],'-p','55439','-d','postgres','-v','ON_ERROR_STOP=1']
def query(sql):
    return subprocess.run(args+['-c',sql],capture_output=True,text=True,check=True,timeout=10).stdout.strip()
u,src,ci,g,g2=[str(uuid.uuid4()) for _ in range(5)]
sk=u+':personal'
query(f"insert into auth.users values('{u}'); insert into content_item(id,user_id,canonical_id) values('{ci}','{u}','{src}'); insert into pa_bridge_scope(scope_key,user_id) values('{sk}','{u}'); insert into pa_bridge_grant values('{u}','{g}','{src}','{{}}','{{}}')")
for sql,code in [(f"update pa_revocation_candidate.feed set head=head+1 where user_id='{u}'",'revocation_head_inconsistent'),(f"update pa_revocation_candidate.snapshot set revoked=true where user_id='{u}'",'revocation_snapshot_inconsistent')]:
    failed=subprocess.run(args+['-c',sql],capture_output=True,text=True,timeout=10)
    if failed.returncode==0 or code not in failed.stderr: raise RuntimeError('deferred consistency constraint failed')
writer=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
pending=None
counter=0
def send(sql):
    global counter
    counter+=1; marker=f'READY{counter}'
    writer.stdin.write((sql+';\n\\echo '+marker+'\n').encode());writer.stdin.flush()
    output=b'';deadline=time.monotonic()+10
    while (marker+'\n').encode() not in output:
        remaining=deadline-time.monotonic()
        if remaining<=0 or not select.select([writer.stdout],[],[],remaining)[0]: raise RuntimeError('writer barrier timeout')
        part=os.read(writer.stdout.fileno(),4096)
        if not part: raise RuntimeError('writer exited before barrier')
        output+=part
try:
    send(f"begin; select pa_revocation_candidate.revoke_version('{u}','{g}',1)")
    if not (query(f"select pa_revocation_candidate.page('{u}',null,0)->>'latest_seq'")=='0'): raise RuntimeError("concurrency invariant failed")
    send('rollback')
    if not (query(f"select head from pa_revocation_candidate.feed where user_id='{u}'")=='0'): raise RuntimeError("concurrency invariant failed")
    if not (query(f"select count(*) from pa_revocation_candidate.event where user_id='{u}'")=='0'): raise RuntimeError("concurrency invariant failed")
    send(f"begin; select pa_revocation_candidate.revoke_version('{u}','{g}',1)")
    if not (query(f"select pa_revocation_candidate.page('{u}',null,0)->>'latest_seq'")=='0'): raise RuntimeError("concurrency invariant failed")
    send('commit')
    if not (query(f"select pa_revocation_candidate.page('{u}',null,0)->>'latest_seq'")=='1'): raise RuntimeError("concurrency invariant failed")
    send(f"begin; update pa_bridge_scope set revoked_at=clock_timestamp() where scope_key='{sk}'")
    pending=subprocess.Popen(args+['-c',f"insert into pa_bridge_grant values('{u}','{g2}','{src}','{{}}','{{}}')"],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    deadline=time.monotonic()+5
    while query("select count(*) from pg_catalog.pg_locks where locktype='advisory' and not granted")=='0':
        if time.monotonic()>deadline: raise RuntimeError('no observed advisory wait')
        time.sleep(.01)
    send('commit');out,err=pending.communicate(timeout=10)
    if not (pending.returncode!=0 and b'scope_revoked' in err): raise RuntimeError("concurrency invariant failed")
    if not (query(f"select count(*) from pa_bridge_grant where grant_id='{g2}'")=='0'): raise RuntimeError("concurrency invariant failed")
    print('PASS: committed snapshot visibility, real rollback, withdrawal/insert lock contention.')
finally:
    if writer.poll() is None:
        try:
            _,errors=writer.communicate(b'rollback;\n',timeout=5)
            if writer.returncode: raise RuntimeError('writer session failed: '+errors.decode()[-500:])
        except subprocess.TimeoutExpired: writer.kill();writer.communicate()
    if pending is not None and pending.poll() is None:
        pending.kill();pending.communicate()
