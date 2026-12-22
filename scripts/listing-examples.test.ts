// Runs the fixed listing examples. Part of the build: a failure stops the change going live.
import { runListingExamples } from "../src/modules/listing-compliance/listing-examples";

const { total, failed } = runListingExamples();
for (const name of failed) console.log(`FAIL ${name}`);
console.log(failed.length ? `${failed.length} failed` : `all ${total} examples passed`);
process.exit(failed.length ? 1 : 0);
