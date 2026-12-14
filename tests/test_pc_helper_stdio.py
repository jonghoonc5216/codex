import importlib.util,io,tempfile,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

path=Path(__file__).resolve().parents[1]/'scripts/pc_helper_stdio.py'
spec=importlib.util.spec_from_file_location('pc_helper_stdio',path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)

class WorkerStreams(unittest.TestCase):
    def test_windowless_worker_retains_utf8_text_and_binary_channels(self):
        streams=SimpleNamespace(stdin=None,stdout=None,stderr=None)
        handles={name:io.TextIOWrapper(io.BytesIO(),encoding='utf-8',write_through=True) for name in ['stdin','stdout','stderr']}
        with patch.object(module,'sys',streams),patch.object(module,'windows_pipe',side_effect=handles.__getitem__) as factory:
            module.configure_stdio(worker=True)
        self.assertEqual(factory.call_count,3)
        streams.stdout.reconfigure(encoding='utf-8');streams.stdout.write('문서 결과');self.assertEqual(streams.stdout.buffer.getvalue(),'문서 결과'.encode('utf-8'))
        streams.stderr.write('오류 확인');self.assertEqual(streams.stderr.buffer.getvalue(),'오류 확인'.encode('utf-8'))
        streams.stdout.buffer.write(bytes([0,255]));self.assertTrue(streams.stdout.buffer.getvalue().endswith(bytes([0,255])))
        for stream in handles.values():stream.close()
    def test_existing_redirected_streams_are_not_replaced(self):
        handles={name:io.StringIO() for name in ['stdin','stdout','stderr']};streams=SimpleNamespace(**handles)
        with patch.object(module,'sys',streams),patch.object(module,'windows_pipe') as factory:module.configure_stdio(worker=True)
        factory.assert_not_called()
        for name,stream in handles.items():self.assertIs(getattr(streams,name),stream);stream.close()
    def test_background_main_does_not_require_console_handles(self):
        streams=SimpleNamespace(stdin=None,stdout=None,stderr=None)
        with patch.object(module,'sys',streams),patch.object(module,'windows_pipe') as factory:module.configure_stdio()
        factory.assert_not_called();streams.stdout.write('출력 무시');self.assertEqual(streams.stdin.read(),'')
        for name in ['stdin','stdout','stderr']:getattr(streams,name).close()
if __name__=='__main__':unittest.main()
