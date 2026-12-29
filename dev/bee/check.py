"""Exercise both protocol boundaries without contacting a worker."""
from pathlib import Path
import runpy
import subprocess
from unittest.mock import patch

here = Path(__file__).parent
sha = 'a' * 40
dispatch = runpy.run_path(str(here / 'kehikko-browser'))['dispatch']
with patch.object(subprocess, 'run') as ssh:
    assert dispatch('main') == 125 and not ssh.called
    for code, reply, expected in [(0, b'passed\n', 0), (0, b'failed\n', 17),
                                  (255, b'passed\n', 125), (0, b'', 125)]:
        ssh.return_value = subprocess.CompletedProcess([], code, reply)
        assert dispatch(sha) == expected
    assert ssh.call_args.kwargs['timeout'] == 2200
    ssh.side_effect = subprocess.TimeoutExpired('fake', 1)
    assert dispatch(sha) == 125

subprocess.run(['/bin/bash', '-n', here / 'browser.sh'], check=True)
worker = (here / 'worker').read_text()
assert worker.count('/usr/bin/systemd-run') == 1
script = '''
fake() {
  [[ " $* " == *" --unit=kehikko-browser.service "* &&
     " $* " == *" --property=RuntimeMaxSec=2100 "* &&
     " $* " == *" --property=ExitType=cgroup "* ]] || exit 99
  return "$RESULT"
}
''' + worker.replace('/usr/bin/systemd-run', 'fake').replace('$(cat /etc/kehikko-bee/approved-sha)', sha)
for request, status, reply in [(sha, 0, 'passed\n'), (sha, 17, 'failed\n'),
                               (sha, 1, ''), (sha, 124, ''), ('b' * 40, 0, ''),
                               (sha + ' extra', 0, ''), ('main', 0, '')]:
    result = subprocess.run(['/bin/bash', '-c', script], text=True, stdout=subprocess.PIPE,
                            env={'SSH_ORIGINAL_COMMAND': 'kehikko-browser ' + request,
                                 'RESULT': str(status)})
    assert result.stdout == reply and (result.returncode == 0 if reply else result.returncode != 0)
