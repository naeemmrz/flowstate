use roxmltree::Node;

/// Local (namespace-free) element name.
pub fn local<'a>(n: Node<'a, '_>) -> &'a str {
    n.tag_name().name()
}

/// Attribute by local name. Attributes without a namespace win over namespaced ones.
pub fn attr<'a>(n: Node<'a, '_>, name: &str) -> Option<&'a str> {
    n.attributes()
        .find(|a| a.name() == name && a.namespace().is_none())
        .or_else(|| n.attributes().find(|a| a.name() == name))
        .map(|a| a.value())
}

pub fn attr_f64(n: Node<'_, '_>, name: &str) -> Option<f64> {
    attr(n, name).and_then(|v| v.trim().parse::<f64>().ok()).filter(|v| v.is_finite())
}

pub fn children<'a, 'i>(
    n: Node<'a, 'i>,
    name: &'a str,
) -> impl Iterator<Item = Node<'a, 'i>> + use<'a, 'i> {
    n.children().filter(move |c| c.is_element() && local(*c) == name)
}

pub fn child<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.is_element() && local(*c) == name)
}

/// All element children, in document order.
pub fn elements<'a, 'i>(n: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> + use<'a, 'i> {
    n.children().filter(|c| c.is_element())
}

/// `<gating:coordinate data-type:value="..."/>` and friends: the numeric `value` attributes of the
/// child elements called `name`.
pub fn values(n: Node<'_, '_>, name: &str) -> Vec<f64> {
    children(n, name)
        .filter_map(|c| attr_f64(c, "value"))
        .collect()
}

pub fn parse_doc(xml: &str) -> Result<roxmltree::Document<'_>, crate::WspError> {
    roxmltree::Document::parse(xml).map_err(|e| crate::WspError::Xml(e.to_string()))
}
