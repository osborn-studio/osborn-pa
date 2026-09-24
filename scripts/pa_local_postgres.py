"""Verify the rehearsal connection belongs to a readable native local cluster."""
import json
import os
import plistlib
from pathlib import Path
import re
import subprocess


def assert_native_local_cluster(connection, env, encrypted_image=None):
    result = subprocess.run(
        ['psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', *connection, '-d', 'postgres', '-c',
         "select json_build_object('id',(select system_identifier::text from pg_control_system()),'path',current_setting('data_directory'),'major',current_setting('server_version_num')::integer/10000)"],
        env=env, capture_output=True, text=True, timeout=10)
    if result.returncode:
        raise RuntimeError('LOCAL_CLUSTER_NOT_VERIFIED')
    cluster = json.loads(result.stdout)
    control = subprocess.run(['pg_controldata', cluster['path']],
                             env={**os.environ, 'LC_ALL': 'C'}, capture_output=True, text=True, timeout=10)
    match = re.search(r'Database system identifier:\s*(\d+)', control.stdout)
    if control.returncode or not match or match[1] != cluster['id']:
        raise RuntimeError('LOCAL_CLUSTER_NOT_VERIFIED')
    if encrypted_image:
        attached = plistlib.loads(subprocess.check_output(['hdiutil','info','-plist']))
        images = [image for image in attached.get('images',[]) if Path(image.get('image-path','')).resolve() == encrypted_image]
        if len(images) != 1 or images[0].get('image-encrypted') is not True:
            raise RuntimeError('ENCRYPTED_IMAGE_REQUIRED')
        paths = [Path(entity['mount-point']).resolve() for entity in images[0].get('system-entities',[]) if 'mount-point' in entity]
        if not any(path in Path(cluster['path']).resolve().parents for path in paths):
            raise RuntimeError('CLUSTER_OUTSIDE_ENCRYPTED_IMAGE')
        check = subprocess.check_output(['psql','-X','-w','-qAt',*connection,'-d','postgres','-c',"select current_setting('archive_mode')='off' and current_setting('logging_collector')='off'"],env=env,text=True).strip()
        if check != 't':
            raise RuntimeError('LOCAL_LOGGING_NOT_ISOLATED')
    return cluster['major']
