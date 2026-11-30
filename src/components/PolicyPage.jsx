function PolicyPage({ policy, onShop = () => {} }) {
  return (
    <article className="policy-page" aria-labelledby="policy-title">
      <h1 id="policy-title">{policy.title}</h1>
      {policy.sections.map((section, index) => (
        <section key={section.heading ?? index} className={`policy-section${section.heading ? '' : ' policy-note'}`}>
          {section.heading && <h2>{section.heading}</h2>}
          {section.paragraphs?.map((text) => <p key={text}>{text}</p>)}
          {section.items && (
            <ul>
              {section.items.map((item) => <li key={item}>{item}</li>)}
            </ul>
          )}
        </section>
      ))}
      <button className="policy-back" type="button" onClick={onShop}>
        Voltar para a loja
      </button>
    </article>
  )
}

export default PolicyPage
