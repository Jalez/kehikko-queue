/**
 * What the page says when the host asks whether loading it again would lose anything
 * (`kehikot.unsaved`, protocol 2.196.0), before it updates this module by itself: nothing. There is
 * no field to type in here, and what is shown is read again. An open run is a dialog, which the
 * protocol's client answers "yes" for before it asks this. A field added to this page is answered here.
 */
export const onUnsaved = (): boolean => false
