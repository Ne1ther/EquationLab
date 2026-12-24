import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Geometry baselines use the public font set, independent of a developer's
// UserFonts folder. Private font tests supply their own temporary directories.
const root = join(tmpdir(), 'equationlab-empty-' + randomUUID());
process.env.EQUATIONLAB_USER_FONTS_DIR = join(root, 'UserFonts');
process.env.EQUATIONLAB_USER_FONTS_CONFIG = join(root, 'user-fonts.json');
delete process.env.EQUATIONLAB_USER_FONTS_ENABLED;
process.env.EQUATIONLAB_NATIVE_PORT = '0';
