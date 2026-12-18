import React from 'react';
import type {
  IngredientReferenceRecord,
  PubChemAnnotation,
} from '../services/catalogueApi';

function SupportingReferences({ annotations }: { annotations: PubChemAnnotation[] }) {
  const citedAnnotations = annotations.flatMap((annotation) =>
    annotation.reference ? [{ annotation, reference: annotation.reference }] : [],
  );
  if (!citedAnnotations.length) return null;

  return (
    <details>
      <summary>PubChem supporting references ({citedAnnotations.length})</summary>
      <ul>
        {citedAnnotations.map(({ annotation, reference }, index) => {
          return (
            <li key={`${reference.referenceNumber}:${index}`}>
              <p>
                <strong>{reference.sourceName ?? reference.name ?? 'Source reference'}</strong>
                {reference.citation ? ` · ${reference.citation}` : ''}
              </p>
              {reference.url && (
                <a href={reference.url} target="_blank" rel="noreferrer">
                  Open cited source
                </a>
              )}
              {reference.licenseUrl && (
                <a href={reference.licenseUrl} target="_blank" rel="noreferrer">
                  Source terms
                </a>
              )}
              {annotation.citations.length > 0 && (
                <ul>
                  {annotation.citations.map((citation, citationIndex) => (
                    <li key={`${citation.citation}:${citationIndex}`}>
                      {citation.citation}
                      {citation.publicationDate ? ` · ${citation.publicationDate}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

export function IngredientReferenceCard({
  reference,
}: {
  reference: IngredientReferenceRecord;
}) {
  const pubChem = reference.pubChem;

  return (
    <section className="notice stack" aria-label="Ingredient reference">
      <p>
        <strong>{reference.source?.name ?? 'Reference source'}</strong>
        {' · '}{reference.verification_status}
        {' · '}{reference.review_status}
      </p>

      {pubChem && (
        <section className="stack">
          <h5>PubChem chemical reference</h5>
          <p className="muted">
            PubChem chemical data describes an ingredient reference; it does not establish
            finished-product or individual safety.
          </p>
          <p>
            {pubChem.title && <strong>{pubChem.title}</strong>}
            {pubChem.cid !== null && <> · CID {pubChem.cid}</>}
            {pubChem.sourceUrl && (
              <>
                {' · '}
                <a href={pubChem.sourceUrl} target="_blank" rel="noreferrer">
                  PubChem compound record
                </a>
              </>
            )}
          </p>
          {pubChem.properties[0] && (
            <p>
              {[pubChem.properties[0].IUPACName,
                pubChem.properties[0].MolecularFormula
                  ? `Formula ${pubChem.properties[0].MolecularFormula}`
                  : null,
                pubChem.properties[0].InChIKey
                  ? `InChIKey ${pubChem.properties[0].InChIKey}`
                  : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          {pubChem.identifiers.length > 0 && (
            <p>
              Identifiers:{' '}
              {pubChem.identifiers
                .map((identifier) => `${identifier.type}: ${identifier.value}`)
                .join(', ')}
            </p>
          )}
          {pubChem.annotations.length > 0 && (
            <SupportingReferences annotations={pubChem.annotations} />
          )}
        </section>
      )}

      {reference.source_description && <p>{reference.source_description}</p>}
      {reference.source_functions.length > 0 && (
        <p>Source-reported functions: {reference.source_functions.join(', ')}</p>
      )}

      {reference.source?.code === 'cosing' &&
        reference.regulatory_references.length > 0 && (
          <details>
            <summary>EU CosIng regulatory annex references</summary>
            <p className="muted">
              Regulatory listing information only; this does not establish ingredient approval,
              ingredient safety, or finished-product safety.
            </p>
            {reference.regulatory_references.map((item, index) => (
              <pre
                className="preserved-text"
                key={`${reference.id}:regulatory:${index}`}
              >
                {JSON.stringify(item, null, 2)}
              </pre>
            ))}
          </details>
        )}

      {(reference.assessment_title ||
        reference.assessment_conclusion ||
        reference.assessment_limitations) && (
          <section className="stack">
            <h5>Assessment-related source findings</h5>
            <p className="muted">
              Source-attributed ingredient-level information only; it is not a CARE safety
              determination and does not establish finished-product or individual safety.
            </p>
            {reference.assessment_title && <strong>{reference.assessment_title}</strong>}
            {reference.assessment_conclusion && (
              <p className="preserved-text">
                {reference.assessment_conclusion.slice(0, 500)}
                {reference.assessment_conclusion.length > 500 ? '…' : ''}
              </p>
            )}
            {reference.assessment_limitations && (
              <p className="muted">
                Limitations: {reference.assessment_limitations.slice(0, 500)}
                {reference.assessment_limitations.length > 500 ? '…' : ''}
              </p>
            )}
          </section>
        )}

      {pubChem?.cirAnnotations.length ? (
        <details>
          <summary>
            CIR-attributed assessment annotations ({pubChem.cirAnnotations.length})
          </summary>
          <p className="muted">
            PubChem explicitly attributes these findings to CIR. They are source information,
            not an individualized safety conclusion.
          </p>
          {pubChem.cirAnnotations.slice(0, 5).map((annotation, annotationIndex) => (
            <div className="stack compact-form" key={`${annotation.heading}-${annotationIndex}`}>
              <strong>{annotation.name || annotation.heading}</strong>
              {annotation.text.map((text, textIndex) => (
                <p className="preserved-text" key={`${annotation.heading}:${textIndex}`}>
                  {text}
                </p>
              ))}
              {annotation.reference?.url && (
                <a href={annotation.reference.url} target="_blank" rel="noreferrer">
                  Open cited CIR record
                </a>
              )}
              {annotation.citations.map((citation, citationIndex) => (
                <span className="muted" key={`${citation.citation}:${citationIndex}`}>
                  {citation.citation}
                  {citation.publicationDate ? ` · ${citation.publicationDate}` : ''}
                </span>
              ))}
            </div>
          ))}
        </details>
      ) : null}

      {reference.source_url && (
        <a href={reference.source_url} target="_blank" rel="noreferrer">
          Open source record
        </a>
      )}
      <p className="muted">
        Retrieved {new Date(reference.retrieved_at).toLocaleString()}
        {reference.publication_date ? ` · Published ${reference.publication_date}` : ''}
      </p>
    </section>
  );
}
