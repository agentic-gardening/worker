import 'reflect-metadata';

import { InversifyBinding } from './inversify-binding';
import { WorkerConfig } from './runtime/worker-config';
import { Worker } from './worker';

const config = WorkerConfig.fromEnv(process.env, process.argv);
const container = await new InversifyBinding(config).initBindings();
await container.get(Worker).run();
