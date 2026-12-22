import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvTypes, OPTIONAL_ENV_KEYS } from './validation.env';

@Injectable()
export class TypedConfigService extends ConfigService<EnvTypes> {
    /**
     * A key the schema marks optional (DOMAIN outside prod/stage) returns
     * `undefined` when unset, as its type says (#91). Any other missing key
     * means the config was never validated, so it still throws.
     *
     * A blank optional key is unset too: the schema drops it, but super.get
     * then falls back to process.env, where an exported blank remains.
     */
    get<Key extends keyof EnvTypes>(key: Key): EnvTypes[Key] {
        const val = super.get(key, { infer: true }) as EnvTypes[Key];

        if (OPTIONAL_ENV_KEYS.has(key)) {
            const blank = typeof val === 'string' && val.trim() === '';
            return blank ? (undefined as EnvTypes[Key]) : val;
        }
        if (val === undefined) {
            throw new Error(`Missing env variable: ${String(key)}`);
        }
        return val;
    }
}
