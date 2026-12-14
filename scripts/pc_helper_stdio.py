"""콘솔 없는 Windows 실행파일에서도 문서 처리 파이프를 유지한다."""
import io,os,sys

def windows_pipe(stream_name):
    import ctypes,msvcrt
    from ctypes import wintypes
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.GetStdHandle.argtypes=[wintypes.DWORD];kernel.GetStdHandle.restype=wintypes.HANDLE
    kernel.GetCurrentProcess.argtypes=[];kernel.GetCurrentProcess.restype=wintypes.HANDLE
    kernel.DuplicateHandle.argtypes=[wintypes.HANDLE,wintypes.HANDLE,wintypes.HANDLE,ctypes.POINTER(wintypes.HANDLE),wintypes.DWORD,wintypes.BOOL,wintypes.DWORD]
    kernel.DuplicateHandle.restype=wintypes.BOOL
    original=kernel.GetStdHandle({'stdin':-10,'stdout':-11,'stderr':-12}[stream_name])
    if original in (None,0,ctypes.c_void_p(-1).value):raise OSError('문서 처리 파이프를 확인하세요: '+stream_name)
    copied=wintypes.HANDLE();process=kernel.GetCurrentProcess()
    if not kernel.DuplicateHandle(process,original,process,ctypes.byref(copied),0,False,2):raise ctypes.WinError(ctypes.get_last_error())
    reading=stream_name=='stdin'
    fd=msvcrt.open_osfhandle(copied.value,os.O_BINARY|(os.O_RDONLY if reading else os.O_WRONLY))
    raw=os.fdopen(fd,'rb' if reading else 'wb',buffering=0)
    return io.TextIOWrapper(raw,encoding='utf-8',write_through=not reading)

def configure_stdio(*,worker=False):
    for name in ['stdin','stdout','stderr']:
        if getattr(sys,name) is not None:continue
        if worker:stream=windows_pipe(name)
        else:stream=open(os.devnull,'r' if name=='stdin' else 'w',encoding='utf-8')
        setattr(sys,name,stream);setattr(sys,'__'+name+'__',stream)
