import { nextDocumentFields } from '../../shared/utils/document-number.js';
import { SalesOrder, ExternalReference } from '../../models/runtime.js';
import { command, newId } from '../../shared/utils/document-command.js';
import { authorizeDraftReplay, buildDraftItems, draftHeader } from './sales-draft.service.js';

export function createSalesOrder(user, input) {
  return command(user, 'CREATE_SALES_ORDER', 'sales_order:create', null, input, authorizeDraftReplay, async (session, actor) => {
    const header = draftHeader(input);
    const numbers = await nextDocumentFields(SalesOrder, 'SO', null, session);
    const reference = new ExternalReference({
      sourceSystem: 'PAPER', referenceNo: numbers.documentNo, referenceKind: 'SALES_ORDER',
      correlationId: 'so:' + newId(), items: [],
    });
    const order = new SalesOrder({
      ...numbers,
      workflowStatus: 'DRAFT',
      version: 1,
      createdBy: actor._id,
      externalReferenceIds: [reference._id],
      header: { ...header, flow: 'SIMPLE', externalReferenceId: reference._id },
      note: input.note,
      items: await buildDraftItems(input.lines, session),
      orderAmount: '0',
      currencyCode: 'VND',
    });
    await reference.save({ session });
    await order.save({ session });
    return { document: order };
  });
}
