import { array, integer, isoDate, object, sha256, string, validator } from './validate.ts';

/**
 * The reference result a suite is judged against: the runs of one config on one suite version,
 * fixed by id so later runs do not move it. One baseline per suite name.
 */
export interface Baseline {
  suite: { name: string; version: number };
  configId: string;
  configHash: string;
  createdAt: string;
  runIds: string[];
}

export const validateBaseline = validator<Baseline>(
  object<Baseline>({
    suite: object<Baseline['suite']>({ name: string({ nonEmpty: true }), version: integer(1) }),
    configId: string({ nonEmpty: true }),
    configHash: sha256(),
    createdAt: isoDate(),
    runIds: array(string({ nonEmpty: true }), { nonEmpty: true }),
  }),
);
