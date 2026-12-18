/* First: drop everything a running Kehikot leaks into the environment, so no scenario reaches the person's app. */
import 'kehikot-module-protocol/testing/setup'
/* Then the machine folder of this run, before the module is imported and reads where its queue lives. */
import './machine.ts'
