import importlib.util,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch

path=Path(__file__).resolve().parents[1]/'scripts/pc_helper_registration.py'
spec=importlib.util.spec_from_file_location('pc_helper_registration',path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class Key:
    def __init__(self,name):self.name=name
    def __enter__(self):return self
    def __exit__(self,*args):pass
class Registry:
    HKEY_CURRENT_USER='HKCU';KEY_WRITE=1;REG_SZ=1
    def __init__(self):self.values=[]
    def CreateKeyEx(self,hive,key,*args):
        assert hive==self.HKEY_CURRENT_USER;assert key.startswith('Software\\Classes\\saman-pc-helper');return Key(key)
    def SetValueEx(self,key,name,reserved,kind,value):self.values.append((key.name,name,value))

class LaunchRegistration(unittest.TestCase):
    def test_only_fixed_start_uri_is_accepted(self):
        self.assertTrue(module.open_browser_requested([]))
        for args in [['--no-browser'],['saman-pc-helper://start'],['--no-browser','SAMAN-PC-HELPER://start/']]:self.assertFalse(module.open_browser_requested(args))
        for args in [['https://example.com'],['saman-pc-helper://start?command=anything'],['saman-pc-helper://stop'],['--no-browser','saman-pc-helper://start','--worker'],['saman-pc-helper://start" --worker document'],['--worker']]:
            with self.assertRaises(ValueError):module.open_browser_requested(args)
    def test_per_user_stable_copy_and_quoted_launch_command(self):
        with tempfile.TemporaryDirectory(prefix='saman-launch-') as folder:
            base=Path(folder);source=base/'도구 내려받기.exe';source.write_bytes(b'synthetic executable fixture');registry=Registry()
            target=module.install_launch_link(source,base/'사용자 폴더',registry)
            self.assertEqual(target.read_bytes(),source.read_bytes());self.assertEqual(len(registry.values),4)
            command=next(v for k,n,v in registry.values if k.endswith('shell\\open\\command'))
            self.assertEqual(command,'"'+str(target)+'" --no-browser "%1"')
            before=target.stat().st_mtime_ns;module.install_launch_link(source,base/'사용자 폴더',Registry());self.assertEqual(target.stat().st_mtime_ns,before)
            module.install_launch_link(target,base/'사용자 폴더',Registry())
    def test_failed_update_preserves_existing_installed_tool(self):
        with tempfile.TemporaryDirectory(prefix='saman-launch-') as folder:
            base=Path(folder);source=base/'download.exe';source.write_bytes(b'first');target=module.install_launch_link(source,base,Registry());source.write_bytes(b'second')
            with patch.object(module.os,'replace',side_effect=PermissionError('in use')):
                with self.assertRaises(PermissionError):module.install_launch_link(source,base,Registry())
            self.assertEqual(target.read_bytes(),b'first');self.assertEqual(list(target.parent.glob('*.new-*')),[])
if __name__=='__main__':unittest.main()
